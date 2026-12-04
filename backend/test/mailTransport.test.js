const { test } = require('node:test');
const assert = require('node:assert/strict');

const {
  createMailTransport,
} = require('../config/mailTransport');

const {
  checkMail,
  explainMailError,
} = require('../scripts/checkMail');

const credentials = {
  SMTP_USER: 'penguin.example@gmail.com',
  SMTP_APP_PASSWORD: 'abcdefghijklmnop',
};

function rejectsConfiguration(env) {
  assert.throws(
    () => createMailTransport({
      env,
      createTransport() {
        assert.fail(
          'Invalid configuration must not create a transport',
        );
      },
    }),
    error => error.code === 'MAIL_CONFIGURATION_ERROR',
  );
}

test('Mail configuration normalizes the sender and grouped app password', () => {
  const env = {
    SMTP_USER: ' PENGUIN.EXAMPLE@GMAIL.COM ',
    SMTP_APP_PASSWORD: 'abcd efgh ijkl mnop',
  };

  const original = { ...env };
  const fakeTransport = {};

  const transport = createMailTransport({
    env,

    createTransport(options, defaults) {
      assert.deepEqual(options.auth, {
        user: credentials.SMTP_USER,
        pass: credentials.SMTP_APP_PASSWORD,
      });

      assert.equal(options.secure, true);
      assert.equal(options.tls.rejectUnauthorized, true);
      assert.equal(options.debug, false);

      assert.deepEqual(defaults.from, {
        name: 'Penguin Search',
        address: credentials.SMTP_USER,
      });

      return fakeTransport;
    },
  });

  assert.equal(transport, fakeTransport);
  assert.deepEqual(env, original);
});

test('Missing email credentials are rejected before creating a transport', () => {
  for (const env of [
    {},
    { SMTP_USER: credentials.SMTP_USER },
    { SMTP_APP_PASSWORD: credentials.SMTP_APP_PASSWORD },
  ]) {
    rejectsConfiguration(env);
  }
});

test('Malformed sender addresses and non-Gmail senders are rejected', () => {
  for (const sender of [
    42,
    '',
    'student@ysu.edu',
    'person@gmail.com.evil.test',
    'first..last@gmail.com',
    'person@gmail.com\r\nBcc: other@gmail.com',
  ]) {
    rejectsConfiguration({
      ...credentials,
      SMTP_USER: sender,
    });
  }
});

test('Malformed app passwords are rejected before creating a transport', () => {
  for (const password of [
    '',
    42,
    'short',
    'a'.repeat(17),
    'a'.repeat(15) + '\n',
  ]) {
    rejectsConfiguration({
      ...credentials,
      SMTP_APP_PASSWORD: password,
    });
  }
});

test('The connection check authenticates and closes without sending mail', async () => {
  const calls = [];

  await checkMail(() => ({
    async verify() {
      calls.push('verify');
      return true;
    },

    sendMail() {
      assert.fail('The connection check must not send mail');
    },

    close() {
      calls.push('close');
    },
  }));

  assert.deepEqual(calls, ['verify', 'close']);
});

test('Authentication failures close the transport and produce a safe explanation', async () => {
  const failure = Object.assign(
    new Error('Private SMTP response'),
    { code: 'EAUTH' },
  );

  let closed = false;

  await assert.rejects(
    checkMail(() => ({
      async verify() {
        throw failure;
      },

      close() {
        closed = true;
      },
    })),
    error => error === failure,
  );

  assert.equal(closed, true);

  assert.equal(
    explainMailError(failure),
    'Gmail rejected the login. Check the project email and its app password.',
  );

  assert.equal(
    explainMailError(new Error('Private data')),
    'Email connection check failed. Keep credentials private and share this message.',
  );
});