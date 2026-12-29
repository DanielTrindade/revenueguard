import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Remover quando existir o primeiro teste.
    passWithNoTests: true,
  },
});
