import { runStorageContractSuite } from '../test/storage-contract.js';
import { MemoryStorageAdapter } from './memory-storage.js';

runStorageContractSuite(
  () => new MemoryStorageAdapter(),
  (clock) => new MemoryStorageAdapter({ clock }),
);
