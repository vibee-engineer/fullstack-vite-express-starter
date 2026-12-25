import { vi } from 'vitest';

vi.mock('@shared/config/access', async () => {
  const { testAccess } = await import('./access');
  return {
    get AUTH_MODE() {
      return testAccess.mode;
    },
    get FILE_DOWNLOADS() {
      return testAccess.downloads;
    },
  };
});
