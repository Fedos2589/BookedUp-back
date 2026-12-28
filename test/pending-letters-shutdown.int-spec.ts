import { PasswordHasher } from '@nestjs/authentication';
import request from 'supertest';

import { Mailer } from '../src/mail/mailer.js';
import { ownerInput } from './helpers.js';
import { createTestApp } from './test-app.js';

// A suite of its own: it closes the app.
it('a sign-up still in flight at the shutdown gets its letter before the app is closed', async () => {
  const app = await createTestApp();
  await app.listen(0);
  let sent = false;
  vi.spyOn(app.get(Mailer), 'isOn').mockReturnValue(true);
  vi.spyOn(app.get(Mailer), 'send').mockImplementation(async () => {
    await new Promise((done) => setTimeout(done, 100));
    sent = true;
    return 'sent';
  });
  const hasher = app.get(PasswordHasher);
  const hash = hasher.hash.bind(hasher);
  let release!: () => void;
  const released = new Promise<void>((done) => (release = done));
  const hashing = vi.spyOn(hasher, 'hash').mockImplementationOnce(async (password) => {
    await released;
    return hash(password);
  });

  const signUp = request(app.getHttpServer())
    .post('/auth/sign-up')
    .send(ownerInput())
    .then((res) => res.status);
  await vi.waitFor(() => expect(hashing).toHaveBeenCalled());
  const closed = app.close().then(() => sent);
  // The server stops listening after the onModuleDestroy hooks: they found no letter to wait for.
  await vi.waitFor(() => expect(app.getHttpServer().listening).toBe(false));
  release();

  expect(await signUp).toBe(201);
  expect(await closed).toBe(true);
});
