import jwtConfig from './jwt.config';

describe('jwt config', () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
  });

  function load(env: Record<string, string | undefined>) {
    process.env = { ...saved, ...env };
    return jwtConfig();
  }

  it('refuses to start in production without secrets or with the old public defaults', () => {
    expect(() =>
      load({ NODE_ENV: 'production', JWT_SECRET: undefined, JWT_REFRESH_SECRET: 'r'.repeat(40) }),
    ).toThrow('JWT_SECRET');
    expect(() =>
      load({
        NODE_ENV: 'production',
        JWT_SECRET: 'your-secret-key-change-in-production',
        JWT_REFRESH_SECRET: 'r'.repeat(40),
      }),
    ).toThrow('JWT_SECRET');
    expect(() =>
      load({
        NODE_ENV: 'production',
        JWT_SECRET: 's'.repeat(40),
        JWT_REFRESH_SECRET: 's'.repeat(40),
      }),
    ).toThrow('must be different');
  });

  it('uses the configured secrets in production', () => {
    const config = load({
      NODE_ENV: 'production',
      JWT_SECRET: 's'.repeat(40),
      JWT_REFRESH_SECRET: 'r'.repeat(40),
    });
    expect(config.secret).toBe('s'.repeat(40));
    expect(config.refreshSecret).toBe('r'.repeat(40));
  });

  it('falls back to local values outside production', () => {
    const config = load({ NODE_ENV: 'development', JWT_SECRET: '', JWT_REFRESH_SECRET: undefined });
    expect(config.secret).toBeTruthy();
    expect(config.refreshSecret).toBeTruthy();
    expect(config.secret).not.toBe(config.refreshSecret);
  });
});
