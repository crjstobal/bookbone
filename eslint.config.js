import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  { ignores: ['**/dist/**', '**/cdk.out/**', '**/node_modules/**', 'BookBone icons/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
);
