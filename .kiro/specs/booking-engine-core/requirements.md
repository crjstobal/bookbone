# Requirements Document

## Introduction

This spec defines the booking engine of the `packages/core` package for the staff-based service model. The customer picks the service first, and the service fixes the duration, the buffer, and the eligible staff. Each staff member is a resource with capacity 1 (ADR 0002).

The engine covers availability calculation (buffers, multiple services in one booking, staff schedules, time off, holidays, and minimum lead time) and the operations of hold, confirmation with a code, booking, cancellation, and rescheduling. Instants are stored in UTC together with IANA time zones (ADR 0007). Mutations are idempotent through keys (ADR 0006). A hold blocks the slot but never counts as a confirmed booking (ADR 0004).

Credentials are split by purpose. A Confirmation_Code is single-use and only confirms a Hold. When a Hold is confirmed, the engine issues a separate Management_Token that the requester uses to cancel or reschedule the resulting Booking. The business owner can perform every operation with an Owner_Credential.

Local wall-clock times follow the ADR 0007 policy: a local time that does not exist (spring-forward gap) is rejected with a clear error, and a local time that occurs twice (fall-back overlap) requires an explicit UTC offset.

The core depends only on ports: storage, clock, and email. This spec includes the local adapters: in-memory storage and console email.

Out of scope: classes, tables, deposits, MCP, HTTP, DynamoDB, waitlists, passes, payments, SMS, and OAuth. The choice of the date library and the correctness properties with their tests are resolved in the design phase.

## Glossary

- **Booking_Engine**: Module of `packages/core` that calculates availability and runs the booking operations.
- **Business**: The single business of a deployment. It has an IANA time zone, a service catalog, and a set of staff.
- **Business_Time_Zone**: IANA name of the Business time zone, for example `Europe/Madrid`.
- **Service**: Bookable service with a name, a duration, a buffer, and a list of eligible staff members.
- **Duration**: Real elapsed time, in minutes, that the attention of a Service lasts.
- **Buffer**: Time, in minutes, that is blocked on the resource immediately after the Duration of a Service and cannot be booked by another booking.
- **Staff_Member**: Person who provides Services. A Staff_Member is a resource with capacity 1.
- **Eligible_Staff**: Set of Staff_Member who can provide a given Service.
- **Working_Hours**: Weekly schedule rules of a Staff_Member, expressed as local wall-clock time in the Business_Time_Zone.
- **Time_Off**: Absence interval of a Staff_Member, such as vacation, expressed as local dates in the Business_Time_Zone.
- **Holiday**: Local date of the Business on which no Staff_Member is available.
- **Minimum_Lead_Time**: Minimum notice, in minutes, between the current instant of the Clock_Port and the start of a booking.
- **Slot**: Candidate start instant in UTC for a Service or a Service_Sequence with an assigned Staff_Member.
- **Service_Sequence**: Ordered list of one or more Services included in one booking and provided one after another.
- **Appointment_Block**: UTC interval `[start, end)` that a Booking or Hold occupies on a Staff_Member, including the Buffers.
- **Hold**: Temporary lock of an Appointment_Block, created without customer confirmation, with an expiration instant.
- **Booking**: Confirmed reservation of a Service_Sequence on a Staff_Member.
- **Booking_Status**: State of a reservation: `held`, `confirmed`, `cancelled`, or `expired`.
- **Confirmation_Code**: Random, single-use, short-lived code sent to the customer email. It is used only to confirm a Hold, or to cancel a Hold that is still `held`.
- **Management_Token**: High-entropy random token, distinct from the Confirmation_Code, issued once when a Hold is confirmed or a Booking is created directly. It is used to cancel or reschedule that Booking.
- **Owner_Credential**: Secret presented by the business owner to authorize owner operations.
- **Max_Confirmation_Attempts**: Configurable limit of failed Confirmation_Code attempts per Hold. The default value is 5 and the allowed range is 1 to 100.
- **Local_DateTime**: Date and time of day expressed as local wall-clock time in the Business_Time_Zone, with or without an explicit UTC offset.
- **Nonexistent_Local_Time**: Local_DateTime that falls in a spring-forward gap of the Business_Time_Zone and therefore never occurs.
- **Ambiguous_Local_Time**: Local_DateTime that occurs twice because of a fall-back overlap of the Business_Time_Zone and has no explicit UTC offset.
- **Customer**: Person who books. Identified by name and email.
- **Idempotency_Key**: String sent with a mutation operation so that retries produce a single result.
- **Storage_Port**: Interface of `packages/core` for persistence, with atomic claims and atomic store-if-absent of keys.
- **Clock_Port**: Interface of `packages/core` that provides the current instant in UTC.
- **Email_Port**: Interface of `packages/core` for sending email messages.
- **Memory_Storage_Adapter**: Local adapter that implements the Storage_Port in memory.
- **Console_Email_Adapter**: Local adapter that implements the Email_Port by writing the message to the console.
- **Claim**: Atomic operation of the Storage_Port that reserves an Appointment_Block on a Staff_Member if it does not overlap another active Hold or a confirmed Booking.
- **Hold_Duration**: Configurable time, in minutes, that a Hold stays active before it expires.

## Requirements

### Requirement 1: Service and staff catalog

**User Story:** As a developer adapting Bookbone for a business, I want to define services with duration, buffer, and eligible staff, so that the customer picks the service first and the engine derives the rest.

#### Acceptance Criteria

1. THE Booking_Engine SHALL represent each Service with a unique non-empty identifier of 1 to 64 characters, an integer Duration of 1 to 1440 minutes, an integer Buffer of 0 to 1440 minutes, and an Eligible_Staff of 1 to 100 Staff_Member without duplicates.
2. IF a Service has an empty, repeated, or longer than 64 characters identifier, a Duration outside the range of 1 to 1440 minutes or not an integer, a Buffer outside the range of 0 to 1440 minutes or not an integer, or an Eligible_Staff that is empty, has more than 100 elements, or has duplicate elements, THEN THE Booking_Engine SHALL reject the whole configuration with an error that names the Service and the invalid field, and keep the previous valid configuration unchanged.
3. IF a Service references a nonexistent Staff_Member in the Eligible_Staff, THEN THE Booking_Engine SHALL reject the whole configuration with an error that names the Service and the Staff_Member, and keep the previous valid configuration unchanged.
4. THE Booking_Engine SHALL represent each Staff_Member as a resource with a unique non-empty identifier of 1 to 64 characters and a capacity exactly equal to 1.
5. WHEN the configuration is loaded, THE Booking_Engine SHALL read the Business_Time_Zone as an IANA name and accept only names present in the IANA time zone database (for example, "Europe/Madrid").
6. IF the Business_Time_Zone is missing, empty, or not a valid IANA name, THEN THE Booking_Engine SHALL reject the whole configuration with an error that states the Business_Time_Zone is invalid and includes the received value, and keep the previous valid configuration unchanged.

### Requirement 2: Availability query by service

**User Story:** As a customer, I want to see the available slots for the service I chose, so that I can pick a time that fits me.

#### Acceptance Criteria

1. WHEN the availability of a Service is requested for an interval of local dates of the Business_Time_Zone, THE Booking_Engine SHALL return the Slots of the Staff_Member of the Eligible_Staff, each with a start and end instant in UTC, the Staff_Member, and the Business_Time_Zone.
2. THE Booking_Engine SHALL calculate the end of each Slot as the start plus the Duration of the Service in real elapsed time.
3. THE Booking_Engine SHALL exclude from the Slots any start whose Appointment_Block overlaps a confirmed Booking or an active Hold of the same Staff_Member.
4. THE Booking_Engine SHALL exclude from the Slots any Staff_Member that does not belong to the Eligible_Staff of the Service.
5. WHEN the availability is requested with a specific Staff_Member of the Eligible_Staff, THE Booking_Engine SHALL return only the Slots of that Staff_Member.
6. IF the availability of a nonexistent Service is requested, THEN THE Booking_Engine SHALL return an error that identifies the requested Service and return no Slot.
7. IF the requested date interval has its end before its start, THEN THE Booking_Engine SHALL return an invalid-interval error and return no Slot.
8. THE Booking_Engine SHALL calculate availability without modifying the state of the Storage_Port.
9. WHEN the availability is requested and no Slot meets the criteria, THE Booking_Engine SHALL return an empty list of Slots without an error.
10. IF the availability is requested with a Staff_Member that does not belong to the Eligible_Staff of the Service, THEN THE Booking_Engine SHALL return an error that identifies the Staff_Member and return no Slot.
11. IF the requested date interval exceeds 31 calendar days, THEN THE Booking_Engine SHALL return an interval-exceeded error and return no Slot.

### Requirement 3: Buffers between bookings

**User Story:** As a business owner, I want each service to block preparation time after the attention, so that the staff do not run out of margin between customers.

#### Acceptance Criteria

1. THE Booking_Engine SHALL calculate the Appointment_Block of a Service as the half-open UTC interval [Slot start, Slot start + Duration + Buffer), with a Duration of 1 to 1440 minutes and a Buffer of 0 to 1440 minutes, both in whole minutes.
2. WHEN two consecutive Appointment_Block of the same Staff_Member touch at one instant (the end of one equals the start of the other), THE Booking_Engine SHALL treat them as non-overlapping and allow both bookings.
3. WHEN two Appointment_Block of the same Staff_Member share at least 1 minute of interval, THE Booking_Engine SHALL treat them as overlapping and exclude the Slot that causes the overlap from the offered Slots.
4. WHEN the Booking_Engine calculates the Slots of a day, THE Booking_Engine SHALL offer a Slot only if Slot start + Duration is less than or equal to the end of the Working_Hours of that day, without requiring the Buffer to fit inside the Working_Hours.
5. WHEN a Service has a Buffer of 0 minutes, THE Booking_Engine SHALL calculate the Appointment_Block with a length exactly equal to the Duration.
6. IF a Service has a Buffer that is negative, not an integer, or greater than 1440 minutes, THEN THE Booking_Engine SHALL reject the calculation of the Appointment_Block with an error that states the Buffer is not valid, and offer no Slots for that Service.

### Requirement 4: Bookings with several services

**User Story:** As a customer, I want to book several services in one appointment, so that I do not have to make one booking per service.

#### Acceptance Criteria

1. WHEN the availability of a Service_Sequence of 1 to 10 Services is requested, THE Booking_Engine SHALL return only the Slots in which all the Services of the sequence are provided one after another, in the given order, with no overlap between their Appointment_Block and no gap between them other than the Buffer of the previous Service.
2. WHEN the availability of a Service_Sequence is requested and no Slot satisfies all the Services, THE Booking_Engine SHALL return an empty list of Slots without indicating an error.
3. THE Booking_Engine SHALL assign to each Service of the Service_Sequence a Staff_Member that belongs to its own Eligible_Staff and has no other Appointment_Block, Hold, or Booking overlapping the Appointment_Block of that Service.
4. THE Booking_Engine SHALL calculate the Appointment_Block of each Service of the sequence with its own Duration and its own Buffer, so that the start of the next Service coincides exactly with the end of the Duration plus the Buffer of the previous Service.
5. WHERE a single Staff_Member is eligible for all the Services of the Service_Sequence, THE Booking_Engine SHALL include in the result, in addition to the other Slots, the Slots in which that single Staff_Member attends the whole sequence.
6. IF the Service_Sequence is empty, contains more than 10 Services, or contains a nonexistent Service, THEN THE Booking_Engine SHALL reject the request with an error that states which of these causes applies (and the nonexistent Service, if applicable), without returning Slots or modifying any data.
7. WHEN a Hold or a Booking is created for a Service_Sequence, THE Booking_Engine SHALL claim all the Appointment_Block of the sequence in a single atomic operation, so that all are claimed or none.
8. IF any Appointment_Block of the Service_Sequence cannot be claimed when creating a Hold or a Booking, THEN THE Booking_Engine SHALL reject the operation with an error that states the Slot is no longer available, leaving no Appointment_Block claimed by that request.
9. WHEN a Service_Sequence is confirmed, cancelled, or rescheduled, THE Booking_Engine SHALL apply the operation to all the Appointment_Block of the sequence in a single atomic operation, and if the operation cannot be applied to all of them, THE Booking_Engine SHALL leave all the Appointment_Block in their previous state and return an error that states the cause.

### Requirement 5: Staff schedules, time off, and holidays

**User Story:** As a business owner, I want to define staff schedules, their time off, and holidays, so that the engine offers only times at which service can be provided.

#### Acceptance Criteria

1. THE Booking_Engine SHALL interpret each Working_Hours rule as local wall-clock time in the Business_Time_Zone and expand it to UTC instants for each requested local date, applying the UTC offset that the Business_Time_Zone has on that date, including daylight saving transition days.
2. THE Booking_Engine SHALL offer Slots of a Staff_Member only when the start and the end of the Slot are inside an interval of its Working_Hours, with both ends included.
3. WHILE a local date is inside a Time_Off of a Staff_Member, with the start and end dates of the Time_Off included, THE Booking_Engine SHALL exclude all the Slots of that Staff_Member on that date.
4. WHILE a local date is a Holiday, THE Booking_Engine SHALL exclude all the Slots of all the Staff_Member on that date.
5. WHERE the Working_Hours of a Staff_Member defines two or more intervals on the same day, THE Booking_Engine SHALL offer Slots inside each interval and no Slot whose start and end are not both inside the same interval.
6. IF a Time_Off has an end date before its start date, THEN THE Booking_Engine SHALL reject the configuration with an invalid-interval error that names the Staff_Member, and SHALL keep the previous Time_Off configuration unchanged.
7. IF a Working_Hours rule has an end time less than or equal to its start time, THEN THE Booking_Engine SHALL reject the configuration with an error that names the Staff_Member and the day of the week, and SHALL keep the previous Working_Hours configuration unchanged.
8. WHEN a Time_Off or a Holiday is created over dates with confirmed Bookings, THE Booking_Engine SHALL keep those Bookings with the same status, date, and time, and SHALL continue to exclude new Slots on those dates.
9. IF two Working_Hours intervals of the same Staff_Member on the same day overlap, THEN THE Booking_Engine SHALL reject the configuration with an error that names the Staff_Member and the day of the week, and SHALL keep the previous Working_Hours configuration unchanged.

### Requirement 6: Minimum lead time

**User Story:** As a business owner, I want to require a minimum notice to book, so that nobody books for a few minutes ahead without preparation margin.

#### Acceptance Criteria

1. THE Booking_Engine SHALL read the Minimum_Lead_Time as an integer between 0 and 525600 minutes, both included.
2. IF the configured Minimum_Lead_Time is not an integer between 0 and 525600 minutes, THEN THE Booking_Engine SHALL reject the configuration with an invalid-configuration error and keep the last valid Minimum_Lead_Time.
3. WHILE the start of a Slot is earlier than the Clock_Port instant plus the Minimum_Lead_Time, THE Booking_Engine SHALL exclude that Slot from the availability.
4. IF a Hold is requested with a start earlier than the Clock_Port instant plus the Minimum_Lead_Time, THEN THE Booking_Engine SHALL reject the request with an insufficient-lead-time error, without creating the Hold and without modifying the existing availability.
5. WHEN the start of a Slot is equal to the Clock_Port instant plus the Minimum_Lead_Time, THE Booking_Engine SHALL include that Slot in the availability.
6. WHEN a Hold is requested with a start equal to or later than the Clock_Port instant plus the Minimum_Lead_Time, THE Booking_Engine SHALL accept the request with respect to lead time.
7. THE Booking_Engine SHALL obtain the current instant only from the Clock_Port.

### Requirement 7: Create a hold

**User Story:** As an agent booking on behalf of a customer, I want to temporarily lock a slot, so that the customer has time to confirm.

#### Acceptance Criteria

1. WHEN a Hold is requested with a Service_Sequence, a start, a Staff_Member per Service, the Customer data, and an Idempotency_Key, THE Booking_Engine SHALL create a Hold with Booking_Status `held` and an expiration instant equal to the Clock_Port instant plus the Hold_Duration.
2. WHEN a Hold is created, THE Booking_Engine SHALL claim all the Appointment_Block of the Service_Sequence through a single atomic Claim of the Storage_Port, so that all are claimed or none.
3. WHEN a Hold is created, THE Booking_Engine SHALL generate a random Confirmation_Code and send it to the Customer email through the Email_Port.
4. WHEN a Hold is created, THE Booking_Engine SHALL return the Hold identifier, the expiration instant, and the Booking_Status, without including the Confirmation_Code and without issuing a Management_Token.
5. IF the Claim fails because an Appointment_Block overlaps another active Hold or a confirmed Booking, THEN THE Booking_Engine SHALL return a slot-unavailable error, not create the Hold, and leave no Appointment_Block claimed by the request.
6. IF the requested start does not correspond to a valid Slot according to Working_Hours, Time_Off, Holiday, and Eligible_Staff, THEN THE Booking_Engine SHALL reject the request with an error that states which of those four causes invalidates it, without claiming any Appointment_Block.
7. IF sending the Confirmation_Code through the Email_Port fails, THEN THE Booking_Engine SHALL release the Hold and its Appointment_Block in the same operation and return an email-delivery error, so that the slot is immediately available to other customers.
8. THE Booking_Engine SHALL read the Hold_Duration as an integer between 1 and 1440 minutes.
9. WHILE a Hold has Booking_Status `held` and the Clock_Port instant is earlier than its expiration instant, THE Booking_Engine SHALL exclude its Appointment_Block from the availability of other customers.
10. IF the Customer data does not include an email with a valid format of up to 254 characters and a non-empty name of up to 100 characters, THEN THE Booking_Engine SHALL reject the request with a validation error that states the invalid field, without creating the Hold or claiming any Appointment_Block.
11. IF a Hold is requested with an Idempotency_Key already used with the same parameters, THEN THE Booking_Engine SHALL return the result of the original Hold without creating a new Hold, without claiming Appointment_Block again, and without resending the Confirmation_Code.
12. IF a Hold is requested with an Idempotency_Key already used with different parameters, THEN THE Booking_Engine SHALL reject the request with an idempotency-key-conflict error and not modify the original Hold.
13. THE Booking_Engine SHALL store the Confirmation_Code only as a non-reversible derived value, so that the Confirmation_Code cannot be recovered from stored data.

### Requirement 8: Confirm a hold with a code

**User Story:** As a customer, I want to confirm my booking with a code sent to my email, so that no agent can commit me without my agreement.

#### Acceptance Criteria

1. WHEN a correct Confirmation_Code is received for a Hold with Booking_Status `held` whose expiration instant is later than the Clock_Port instant, THE Booking_Engine SHALL change the Booking_Status of the Hold to `confirmed` and return the Booking_Status `confirmed` to the requester.
2. WHEN a confirmation request for a Hold is received, THE Booking_Engine SHALL accept as the means of confirmation only a correct Confirmation_Code or a valid Owner_Credential.
3. IF the confirmation request for a Hold includes neither a correct Confirmation_Code nor a valid Owner_Credential, THEN THE Booking_Engine SHALL reject the confirmation with an authorization error and keep the Booking_Status of the Hold unchanged.
4. IF the Confirmation_Code is incorrect for a Hold with Booking_Status `held` whose expiration instant is later than the Clock_Port instant, THEN THE Booking_Engine SHALL reject the confirmation with an authorization error that does not state the Booking_Status, keep the Hold unchanged, and increase by 1 the failed-attempts counter of that Hold.
5. IF the Clock_Port instant is equal to or later than the expiration of the Hold and the request includes the correct Confirmation_Code or a valid Owner_Credential, THEN THE Booking_Engine SHALL reject the confirmation with a hold-expired error, and not increase the failed-attempts counter. IF the request includes neither, THEN THE Booking_Engine SHALL reject it with the same authorization error as for an unknown Hold, without revealing that the Hold expired and without increasing the failed-attempts counter.
6. IF the number of failed attempts of a Hold is greater than or equal to the Max_Confirmation_Attempts, THEN THE Booking_Engine SHALL reject every later confirmation of that Hold with an attempt-limit error, even with the correct Confirmation_Code, and keep the Booking_Status of the Hold unchanged.
7. WHEN a Confirmation_Code is used successfully, THE Booking_Engine SHALL invalidate that code, so that any later use without a valid Owner_Credential is rejected with the same authorization error as for an unknown Hold, without revealing the Booking_Status.
8. THE Booking_Engine SHALL store the Confirmation_Code only as a non-reversible derived value and SHALL compare codes in constant time.
9. THE Booking_Engine SHALL exclude the Confirmation_Code from log records and from the results returned by the confirmation, query, and listing operations.
10. WHEN a Hold is confirmed, THE Booking_Engine SHALL keep the same Appointment_Block that the Hold claimed, without creating a new Claim.
11. THE Booking_Engine SHALL authorize a confirmation request before it checks whether the Hold exists or what its Booking_Status is. IF the request does not include a valid Owner_Credential and the Hold does not exist or its Booking_Status is `confirmed` or `cancelled`, THEN THE Booking_Engine SHALL reject the confirmation with an authorization error that carries no details, identical to the one returned for a wrong secret, without modifying any Hold. IF the request includes a valid Owner_Credential and the Hold does not exist or its Booking_Status is not `held`, THEN THE Booking_Engine SHALL reject the confirmation with an error that states the Hold does not exist or the current Booking_Status, without modifying any Hold.
12. THE Booking_Engine SHALL read the Max_Confirmation_Attempts from the engine configuration as an integer between 1 and 100, both included, and SHALL use the value 5 WHEN the configuration does not define it.
13. IF the configured Max_Confirmation_Attempts is not an integer between 1 and 100, THEN THE Booking_Engine SHALL reject the configuration with a validation error that names the Max_Confirmation_Attempts and includes the received value, and keep the last valid configuration unchanged.
14. WHEN a Hold is confirmed successfully, THE Booking_Engine SHALL issue a Management_Token for the resulting Booking, generated independently from the Confirmation_Code, with at least 128 bits of entropy from a cryptographically secure random source.
15. WHEN a Hold is confirmed successfully, THE Booking_Engine SHALL return the Management_Token to the requester in that response only, and SHALL NOT return it in any later response of any operation.
16. THE Booking_Engine SHALL store the Management_Token only as a non-reversible derived value and SHALL compare Management_Tokens in constant time.
17. THE Booking_Engine SHALL exclude the Management_Token from log records and from the results returned by every operation other than the single response that issues it.

### Requirement 9: Direct booking with the owner credential

**User Story:** As a business owner, I want to create a confirmed booking without a customer code, so that I can record appointments taken by phone or in person.

#### Acceptance Criteria

1. WHEN a booking is requested with a valid Owner_Credential, a Service_Sequence, a start (a valid UTC instant that meets the valid Slot rules), the Customer data, and an Idempotency_Key, THE Booking_Engine SHALL create a Booking with Booking_Status `confirmed` through a single Claim, issue a Management_Token for that Booking, and return the identifier of the created Booking together with the Management_Token.
2. WHEN a valid Owner_Credential is received to confirm an active Hold (not expired and with Booking_Status `held`), THE Booking_Engine SHALL change the Booking_Status of the Hold to `confirmed` without requiring a customer code, issue a Management_Token for the resulting Booking, and return it in that response only.
3. IF the Owner_Credential is not valid or is not provided, THEN THE Booking_Engine SHALL reject the direct booking with an authorization error, create no Booking or Hold, and modify no existing Booking or Hold.
4. THE Booking_Engine SHALL compare the Owner_Credential in constant time and exclude it from log records.
5. IF the Claim of a direct booking fails because of an overlap, THEN THE Booking_Engine SHALL return a slot-unavailable error, not create the Booking, and not modify the existing Claims.
6. IF the Hold indicated in a confirmation with a valid Owner_Credential does not exist, has expired, or does not have Booking_Status `held`, THEN THE Booking_Engine SHALL return an error that states the Hold does not exist, expired, or is not `held`, and not modify the Booking_Status of any Booking.
7. WHEN a direct booking request is repeated with the same Idempotency_Key and the same parameters, THE Booking_Engine SHALL return the result of the first request without creating an additional Booking or Claim and without issuing a new Management_Token.
8. IF required Customer data or the Service_Sequence is missing, or the start is not valid, in a direct booking with a valid Owner_Credential, THEN THE Booking_Engine SHALL reject the request with a validation error that identifies the invalid field and create no Booking or Claim.

### Requirement 10: Hold expiration

**User Story:** As a customer, I want held slots that are not confirmed to be released automatically, so that other people can book them.

#### Acceptance Criteria

1. WHEN the Clock_Port instant is greater than or equal to the expiration of a Hold with Booking_Status `held` (expiration = Hold creation instant + Hold_Duration), THE Booking_Engine SHALL change the Booking_Status of the Hold to `expired` and release its Appointment_Block.
2. WHEN an availability query or a Claim is received, THE Booking_Engine SHALL evaluate the expiration of the affected Holds with the Clock_Port instant taken at the start of that operation, without depending on a background process.
3. WHILE a Hold has Booking_Status `held` or `expired`, THE Booking_Engine SHALL exclude it from every count and listing of confirmed Bookings.
4. WHEN a Hold becomes `expired`, THE Booking_Engine SHALL accept a new Claim on the same Appointment_Block, provided that no other `held` Hold or confirmed Booking occupies it.
5. WHEN the Clock_Port instant is exactly equal to the expiration of a Hold, THE Booking_Engine SHALL treat the Hold as `expired`.
6. IF an attempt is made to confirm a Hold with Booking_Status `expired` with the correct Confirmation_Code or a valid Owner_Credential, THEN THE Booking_Engine SHALL reject the confirmation with an error that states the Hold expired, keep the Hold as `expired`, and create no confirmed Booking. IF the attempt includes neither, THEN THE Booking_Engine SHALL reject it with the same authorization error as for an unknown Hold.

### Requirement 11: Cancel a reservation

**User Story:** As a customer, I want to cancel my reservation, so that the slot is free for other people.

#### Acceptance Criteria

1. WHEN the cancellation of a Booking with Booking_Status `confirmed` is requested with an Idempotency_Key and either the Management_Token of the Booking or a valid Owner_Credential, and the Clock_Port instant is not later than the cancellation deadline, THE Booking_Engine SHALL change the Booking_Status to `cancelled`, release its Appointment_Block, and return the Booking with Booking_Status `cancelled`.
2. WHEN the cancellation of a Hold with Booking_Status `held` is requested with an Idempotency_Key and either the Confirmation_Code of that Hold or a valid Owner_Credential, THE Booking_Engine SHALL change its Booking_Status to `cancelled`, release its Appointment_Block, invalidate the Confirmation_Code so that it cannot be used again, and return the Hold with Booking_Status `cancelled`.
3. WHEN a Booking changes to Booking_Status `cancelled`, THE Booking_Engine SHALL include its released slots in the next availability query, without delay.
4. THE Booking_Engine SHALL authorize a cancellation request before it checks whether the Booking or Hold exists or what its Booking_Status is. IF the Booking or Hold does not exist and the request includes a valid Owner_Credential, THEN THE Booking_Engine SHALL reject the cancellation with an error that states it does not exist, without modifying any data. IF the Booking or Hold does not exist and the request includes no valid Owner_Credential, THEN THE Booking_Engine SHALL reject the cancellation with an authorization error that carries no details.
5. IF the Booking_Status of the Booking is `cancelled` or `expired`, or the Booking_Status of the Hold is not `held`, THEN THE Booking_Engine SHALL reject a cancellation that includes a valid Owner_Credential with an error that states the current Booking_Status, and SHALL reject a cancellation without a valid Owner_Credential with an authorization error that carries no details, without modifying any data in either case.
6. WHERE the business configures a cancellation deadline of 0 to 525600 minutes, THE Booking_Engine SHALL reject the cancellation of a `confirmed` Booking when the Clock_Port instant is later than the Booking start minus the deadline, with a deadline-passed error, keeping the Booking_Status `confirmed` and its Appointment_Block.
7. THE Booking_Engine SHALL calculate the Booking start and the cancellation limit as UTC instants derived from the local time of the Business_Time_Zone, and SHALL accept the cancellation when the Clock_Port instant is equal to the limit.
8. IF the cancellation request of a `confirmed` Booking includes neither the Management_Token of that Booking nor a valid Owner_Credential, or includes a Management_Token that does not correspond to that Booking, or includes a Confirmation_Code, THEN THE Booking_Engine SHALL reject the cancellation with an authorization error, without modifying any data or revealing the Booking_Status.
9. IF the cancellation request of a `held` Hold includes neither the Confirmation_Code of that Hold nor a valid Owner_Credential, or includes a Management_Token, THEN THE Booking_Engine SHALL reject the cancellation with an authorization error, without modifying any data or revealing the Booking_Status.
10. IF the cancellation request of a `held` Hold includes an incorrect Confirmation_Code, THEN THE Booking_Engine SHALL reject it with an authorization error and increase by 1 the failed-attempts counter of that Hold, and the limit of Max_Confirmation_Attempts SHALL apply to this operation in the same way as to confirmation.
11. WHEN a cancellation request is repeated with an Idempotency_Key already processed for the same Booking, THE Booking_Engine SHALL return the result of the first request without applying a second change.
12. WHEN a Booking is cancelled, THE Booking_Engine SHALL invalidate its Management_Token, so that any later use without a valid Owner_Credential is rejected with the same authorization error as for an unknown Booking, without revealing the current Booking_Status.

### Requirement 12: Reschedule a booking

**User Story:** As a customer, I want to move my booking to another time, so that I do not have to cancel and book again.

#### Acceptance Criteria

1. WHEN the rescheduling of a Booking with Booking_Status `confirmed` to a new valid start is requested with an Idempotency_Key, THE Booking_Engine SHALL claim the new Appointment_Block and release the previous ones in a single atomic operation, so that no observer sees the Booking without Appointment_Block, or with the new and the previous blocks at the same time.
2. IF the Claim of the new slot fails, THEN THE Booking_Engine SHALL return an error that states the slot is not available and keep the original Booking with its start, its Staff_Member, its Appointment_Block, and its Booking_Status `confirmed`.
3. WHEN the rescheduling ends successfully, THE Booking_Engine SHALL keep the Booking identifier, its Booking_Status `confirmed`, and its Management_Token, and SHALL return the new start and the assigned Staff_Member without returning the Management_Token.
4. WHEN the rescheduling of a Booking is requested, THE Booking_Engine SHALL validate the new start with the same Working_Hours, Time_Off, Holiday, Eligible_Staff, and Minimum_Lead_Time rules as a new booking.
5. IF the new start breaks any of the rules of criterion 4, THEN THE Booking_Engine SHALL reject the rescheduling with an error that states the broken rule and keep the original Booking unchanged.
6. WHEN the new slot overlaps only the previous Appointment_Block of the same Booking, THE Booking_Engine SHALL accept the rescheduling.
7. IF the Booking does not exist or its Booking_Status is not `confirmed`, THEN THE Booking_Engine SHALL return an error that states the Booking does not exist or its current Booking_Status only when the request includes a valid Owner_Credential, and otherwise SHALL return an authorization error that carries no details, without modifying any data in either case.
8. WHEN the rescheduling of a Booking is requested, THE Booking_Engine SHALL require the Management_Token of the Booking or a valid Owner_Credential, and SHALL NOT accept a Confirmation_Code.
9. IF the Management_Token is incorrect or missing, a Confirmation_Code is presented instead, and no valid Owner_Credential is presented, THEN THE Booking_Engine SHALL reject the request with an authorization error and keep the Booking unchanged.
10. WHERE the business configures a cancellation deadline, THE Booking_Engine SHALL reject with an error that states the missed deadline every rescheduling request received within that deadline before the current start of the Booking, and keep the Booking unchanged.
11. WHEN a rescheduling request is repeated with an Idempotency_Key already processed and the same parameters, THE Booking_Engine SHALL return the result of the first request without creating new Appointment_Block.

### Requirement 13: No double booking and atomic claims

**User Story:** As a business owner, I want never to have two overlapping appointments for the same person, so that no customer arrives and finds the slot taken.

#### Acceptance Criteria

1. IF a Claim requests an Appointment_Block that overlaps the Appointment_Block of a confirmed Booking of the same Staff_Member, THEN THE Booking_Engine SHALL reject the Claim with a conflict error and leave the existing confirmed Booking unchanged. Two Appointment_Block overlap when the start of each is strictly earlier than the end of the other; contiguous blocks (the end of one equals the start of the other) do not overlap.
2. IF a Claim requests an Appointment_Block that overlaps the Appointment_Block of an active Hold of the same Staff_Member, THEN THE Booking_Engine SHALL reject the Claim with a conflict error and leave the existing Hold unchanged. A Hold is active while it has not been confirmed, cancelled, or reached its expiration time.
3. WHEN two or more concurrent Claim request overlapping Appointment_Block of the same Staff_Member, THE Storage_Port SHALL accept exactly one Claim and reject the others with a conflict error, without any rejected Claim leaving a registered block.
4. THE Storage_Port SHALL run each Claim as an atomic operation that checks the overlap and registers the block without any other Claim being able to observe an intermediate state.
5. IF a multi-resource Claim fails on any of its Appointment_Block, THEN THE Storage_Port SHALL reject the whole Claim with a conflict error that identifies the Appointment_Block that failed, and SHALL leave all the other blocks of that Claim unchanged, so that the number of registered blocks after the rejection equals the number before the Claim.
6. THE Booking_Engine SHALL keep on each Staff_Member a maximum of 1 active Appointment_Block (confirmed Booking or active Hold) at any instant.

### Requirement 14: Idempotency keys

**User Story:** As an agent that retries requests after a timeout, I want repeating an operation not to create duplicates, so that a retry does not generate two bookings.

#### Acceptance Criteria

1. WHEN a create-Hold, confirm, book, cancel, or reschedule operation is received, THE Booking_Engine SHALL accept an Idempotency_Key of 1 to 128 characters.
2. WHEN a mutation operation is received with an unseen Idempotency_Key, THE Booking_Engine SHALL execute it and store its result together with the key and a digest of the payload through the atomic store of the Storage_Port.
3. WHEN a mutation operation is received with an Idempotency_Key already stored and the same payload, THE Booking_Engine SHALL return the stored result without executing the operation again and without modifying the state of any Hold or Booking.
4. WHEN 2 to 100 retries of a booking operation are received with the same Idempotency_Key and the same payload, THE Booking_Engine SHALL produce exactly one Hold or one Booking and return the same result in all the retries, except that the Management_Token is returned only in the response of the first execution.
5. IF an Idempotency_Key already stored is received with a different payload, THEN THE Booking_Engine SHALL reject the operation with an idempotency-key-conflict error, keep the stored result unchanged, and not modify the state of any Hold or Booking.
6. WHEN two or more operations with the same Idempotency_Key and the same payload arrive concurrently, THE Booking_Engine SHALL execute the operation only once and return the same result to all of them, except that the Management_Token is returned only to the execution that issued it.
7. WHEN the configured retention period of an Idempotency_Key elapses, THE Storage_Port SHALL treat the key as unseen, so that a later operation with that key is executed as new.
8. IF a mutation operation fails with a business error, THEN THE Booking_Engine SHALL store that error as the result of the key and return the same error in retries with the same payload within the retention period.
9. IF a mutation operation is received without an Idempotency_Key, with an empty key, or with a key longer than 128 characters, THEN THE Booking_Engine SHALL reject it with a validation error without executing the operation or modifying the state.
10. IF the configured key retention period is not an integer between 1 and 10080 minutes, THEN THE Booking_Engine SHALL reject the configuration with a validation error and not start.
11. WHEN an operation that issues a Management_Token is repeated with an Idempotency_Key already stored and the same payload, THE Booking_Engine SHALL return the stored result without a Management_Token and without issuing a new one, and SHALL indicate in the result that the Management_Token was already issued.
12. THE Booking_Engine SHALL exclude the Confirmation_Code, the Management_Token, and the Owner_Credential from the results stored under an Idempotency_Key.

### Requirement 15: Time, UTC, and IANA zones

**User Story:** As the owner of a business in a zone with daylight saving time, I want times and durations to be correct on clock-change days, so that customers see the real times.

#### Acceptance Criteria

1. THE Booking_Engine SHALL store each instant in UTC with 1-second precision, together with the Business_Time_Zone as an IANA name.
2. WHEN the Booking_Engine receives or returns an instant, THE Booking_Engine SHALL accept and return the instant in ISO 8601 format with an explicit UTC offset (for example, `Z` or `+02:00`).
3. IF a received instant does not meet the ISO 8601 format with offset, THEN THE Booking_Engine SHALL reject the request with an error that states the instant format is not valid, and SHALL keep the stored data unchanged.
4. FOR ALL valid UTC instants and valid IANA zones, converting the instant to local time and back to UTC SHALL produce the original instant (round-trip property).
5. FOR ALL valid local times that do not fall on a clock change, converting the local time to UTC and back to local time SHALL produce the original local time (round-trip property).
6. IF a local time does not exist because of a spring clock change, THEN THE Booking_Engine SHALL reject the time with a LOCAL_TIME_NONEXISTENT error as defined in Requirement 20, and SHALL keep the stored data unchanged.
7. IF a local time occurs twice because of an autumn clock change and does not include an offset, THEN THE Booking_Engine SHALL reject the time with a LOCAL_TIME_AMBIGUOUS error as defined in Requirement 20, and SHALL keep the stored data unchanged.
8. WHEN a local date contains a clock change, THE Booking_Engine SHALL calculate the duration of each Slot as the difference in seconds between its UTC start and end instants, without adding or subtracting the clock-change difference (for example, a 60-minute Slot that crosses a +1 hour change lasts 3600 real seconds).
9. WHEN a local date contains a clock change, THE Booking_Engine SHALL expand the Working_Hours of that date to the real UTC instants of the zone, offering no Slots that start or end at nonexistent local times and offering the Slots of the repeated local hour only once per distinct UTC instant.
10. THE Booking_Engine SHALL calculate the Minimum_Lead_Time and the cancellation deadline as the difference in seconds between UTC instants, without depending on local time or clock changes.
11. THE Booking_Engine SHALL obtain all time zone conversions from a single date library chosen in the design phase, without using another library or manual offset calculations to convert zones.

### Requirement 16: Storage port and in-memory adapter

**User Story:** As a developer, I want a storage port with an in-memory adapter, so that the engine works locally without accounts or keys.

#### Acceptance Criteria

1. THE Booking_Engine SHALL access persistence only through the Storage_Port.
2. WHEN the Booking_Engine requests a Claim of 1 to N Appointment_Block (N at most 100), THE Storage_Port SHALL register all the requested blocks or none, leaving no intermediate states observable by other operations.
3. IF any of the Appointment_Block requested in a Claim is already claimed by another Hold or Booking, THEN THE Storage_Port SHALL reject the whole Claim with an error that indicates a conflict and keep the state of all the blocks unchanged.
4. WHEN the Booking_Engine requests the release of one or several Appointment_Block, THE Storage_Port SHALL leave all the indicated blocks available for a new Claim, and the release of an already available block SHALL complete without an error and without modifying its state.
5. WHEN the Booking_Engine requests to store an Idempotency_Key that does not exist, THE Storage_Port SHALL save it together with its associated result atomically.
6. IF the Booking_Engine requests to store an Idempotency_Key that already exists, THEN THE Storage_Port SHALL keep the original value unmodified and return the result already stored.
7. THE Storage_Port SHALL offer operations to save and read Holds, Bookings, failed confirmation attempts, and configuration data of Services, Staff_Member, Time_Off, and Holiday.
8. WHEN a Hold, Booking, Service, Staff_Member, Time_Off, or Holiday is read with a nonexistent identifier, THE Storage_Port SHALL return an empty result (absence of value) without throwing an error.
9. THE Memory_Storage_Adapter SHALL implement all the operations of the Storage_Port without making network connections or requiring external accounts, keys, or environment variables.
10. WHEN 2 or more concurrent Claim run through `Promise.all` on the Memory_Storage_Adapter with at least one Appointment_Block in common, THE Memory_Storage_Adapter SHALL resolve exactly 1 Claim as successful and the rest as rejected for conflict.
11. THE Booking_Engine SHALL pass 100 % of the tests of the Storage_Port contract suite with the Memory_Storage_Adapter and with any other adapter that implements the Storage_Port.
12. THE `packages/core` SHALL contain in its engine code no import of third-party adapters, of the AWS SDK, or of network libraries, verifiable by an automatic check (lint or test) that fails if any is detected.
13. THE Storage_Port SHALL store the derived values of the Confirmation_Code and of the Management_Token of each Hold and Booking, and SHALL NOT store either secret in a recoverable form.

### Requirement 17: Clock port

**User Story:** As a developer, I want to inject the clock, so that tests are reproducible and the engine does not depend on the machine time.

#### Acceptance Criteria

1. WHEN the Booking_Engine needs the current instant for any calculation, THE Booking_Engine SHALL obtain it exclusively from the Clock_Port, without reading the system or machine clock.
2. WHEN the Clock_Port is invoked to obtain the current instant, THE Clock_Port SHALL deliver a UTC instant with millisecond precision.
3. WHERE a fake clock is injected in tests, THE Booking_Engine SHALL calculate lead time, hold expiration, and cancellation deadlines using only the instant delivered by that clock, so that two runs with the same instant and the same inputs produce identical results.
4. WHERE a fake clock is injected in tests, WHEN the fake clock instant advances, THE Booking_Engine SHALL reflect the new instant in the next operation that reads it, without requiring real waits.
5. THE Booking_Engine SHALL produce identical results in lead time, expiration, and deadline calculations when run with any time zone configured on the machine, given the same UTC instant and the same inputs.
6. IF the Clock_Port does not deliver a valid UTC instant or fails when invoked, THEN THE Booking_Engine SHALL reject the current operation with an error that indicates a clock failure, SHALL NOT use the machine clock as a fallback, and SHALL keep the existing state of bookings and holds unchanged.

### Requirement 18: Email port and console adapter

**User Story:** As a developer, I want confirmation codes to be printed to the console locally, so that I can test the flow without an email service.

#### Acceptance Criteria

1. THE Booking_Engine SHALL send all messages to customers exclusively through the Email_Port, without invoking any other sending channel.
2. WHEN the Booking_Engine sends a message with a Confirmation_Code, THE Console_Email_Adapter SHALL write to the standard output of the console, in a single entry, the full recipient, the subject, and the body of the message, including the Confirmation_Code.
3. THE Console_Email_Adapter SHALL implement the Email_Port and complete the sending without opening network connections and without requiring external credentials or accounts.
4. WHEN a Booking is confirmed, cancelled, or rescheduled, THE Booking_Engine SHALL send a single notice message to the Customer email address through the Email_Port, within a maximum of 5 seconds from the end of the operation.
5. IF sending a confirmation, cancellation, or rescheduling notice fails, THEN THE Booking_Engine SHALL keep the resulting state of the operation without reverting it, return the operation as successful to the requester, and log a failure entry that identifies the notice type and the Booking, showing the Customer email only in masked form (at most 2 visible characters of the local part and the full domain, for example "ab***@example.com") and without including the Confirmation_Code or the Management_Token.
6. IF the Console_Email_Adapter cannot write to the console, THEN THE Console_Email_Adapter SHALL signal the sending failure to the Booking_Engine through the Email_Port without throwing an unhandled exception.
7. THE Booking_Engine SHALL include the Confirmation_Code only in the message that delivers the code for a Hold, and SHALL NOT include the Confirmation_Code or the Management_Token in any confirmation, cancellation, or rescheduling notice.

### Requirement 19: Input validation and privacy

**User Story:** As a developer who will expose the engine through other layers, I want the core to validate its inputs and limit personal data, so that upper layers do not receive invalid data or leak information.

#### Acceptance Criteria

1. WHEN a public operation of the Booking_Engine receives an input, THE Booking_Engine SHALL validate it against the schema of that operation before running any effect on storage.
2. IF an input contains a field that is not in the schema of the operation, THEN THE Booking_Engine SHALL reject the operation with a validation error that names each unknown field and SHALL keep the stored state unchanged.
3. IF an input breaks its schema through a missing field, a field of the wrong type, or a field out of range, THEN THE Booking_Engine SHALL reject the operation with a validation error that names all the invalid fields (up to 50 fields) and SHALL keep the stored state unchanged.
4. WHEN the Booking_Engine registers or updates a Customer, THE Booking_Engine SHALL store only the name (1 to 100 characters) and the email (3 to 254 characters, with a valid email address format).
5. WHEN the Booking_Engine writes a log record, THE Booking_Engine SHALL exclude from the record the Confirmation_Code, the Management_Token, the Owner_Credential, the full email, and the full name of the Customer.
6. IF a public operation of the Booking_Engine fails, THEN THE Booking_Engine SHALL return a typed error with a stable code, independent of the message text, that belongs to a closed set that distinguishes exactly these categories: slot unavailable (`SLOT_UNAVAILABLE`), hold expired (`HOLD_EXPIRED`), insufficient lead time (`INSUFFICIENT_LEAD_TIME`), key conflict (`IDEMPOTENCY_KEY_CONFLICT`), attempt limit (`ATTEMPT_LIMIT_REACHED`), deadline passed (`DEADLINE_PASSED`), authorization (`UNAUTHORIZED`), validation (`VALIDATION_ERROR`), nonexistent local time (`LOCAL_TIME_NONEXISTENT`), and ambiguous local time (`LOCAL_TIME_AMBIGUOUS`).
7. THE Booking_Engine SHALL return the Management_Token only in the single response that issues it, and SHALL exclude it from the results of the query, listing, cancellation, and rescheduling operations.

### Requirement 20: Nonexistent and ambiguous local times

**User Story:** As a developer exposing the engine to agents and customers, I want local times that fall on a clock change to be rejected or disambiguated explicitly, so that no booking or schedule is created at the wrong instant.

#### Acceptance Criteria

1. IF any input of a public operation contains a Nonexistent_Local_Time, THEN THE Booking_Engine SHALL reject the operation with a typed error with the stable code `LOCAL_TIME_NONEXISTENT` that names the invalid field and the received value, and SHALL NOT read a guess or an adjusted time in its place.
2. IF any input of a public operation contains an Ambiguous_Local_Time, THEN THE Booking_Engine SHALL reject the operation with a typed error with the stable code `LOCAL_TIME_AMBIGUOUS` that names the invalid field and the received value, and that includes the two possible UTC offsets of that local time (for example, `+02:00` and `+01:00`).
3. WHEN a Local_DateTime that occurs twice includes an explicit UTC offset that is one of the two valid offsets of that local time, THE Booking_Engine SHALL accept it and convert it to the UTC instant that corresponds to that offset.
4. IF a Local_DateTime includes an explicit UTC offset that is not valid in the Business_Time_Zone for that local time, THEN THE Booking_Engine SHALL reject the operation with a validation error that names the field, the received offset, and the valid offsets of that local time.
5. WHEN an availability query contains a Local_DateTime bound (a local date with a time of day), THE Booking_Engine SHALL apply the criteria 1 to 4 to that bound before calculating any Slot, and SHALL return no Slot WHEN it rejects the query.
6. WHEN a Hold or a direct booking request contains a start expressed as a Local_DateTime, THE Booking_Engine SHALL apply the criteria 1 to 4 before any Claim, and SHALL create no Hold, Booking, or Claim, send no email, and store no Idempotency_Key result WHEN it rejects the request.
7. WHEN a rescheduling request contains a new start expressed as a Local_DateTime, THE Booking_Engine SHALL apply the criteria 1 to 4 before any Claim, and SHALL keep the original Booking, its Appointment_Block, and its Management_Token unchanged WHEN it rejects the request.
8. WHEN a configuration input of Working_Hours, Time_Off, or Holiday contains a Local_DateTime tied to a specific local date (a date-specific Working_Hours entry, or a Time_Off or Holiday with a time of day), THE Booking_Engine SHALL apply the criteria 1 to 4 to that Local_DateTime, and SHALL keep the previous configuration unchanged WHEN it rejects the input.
9. WHEN a weekly recurring Working_Hours rule is configured without a specific date, THE Booking_Engine SHALL accept the rule under the validation of Requirement 5 and SHALL apply Requirement 15, criterion 9 on each date that contains a clock change.
10. THE Booking_Engine SHALL apply the criteria 1 to 4 before any effect on the Storage_Port, so that a rejection caused by a Nonexistent_Local_Time or an Ambiguous_Local_Time leaves the stored state unchanged.
11. FOR ALL Local_DateTime values that exist exactly once in the Business_Time_Zone, converting to UTC and back to local time SHALL produce the original Local_DateTime (round-trip property).
