const nodemailer = require('nodemailer');

function configurationError(message) {
  const error = new Error(message);
  error.code = 'MAIL_CONFIGURATION_ERROR';
  return error;
}

function createMailTransport({
  env = process.env,
  createTransport = nodemailer.createTransport,
} = {}) {
  const user = typeof env.SMTP_USER === 'string'
    ? env.SMTP_USER.trim().toLowerCase()
    : '';

  // Google may display the app password in groups separated by spaces.
  const pass = typeof env.SMTP_APP_PASSWORD === 'string'
    ? env.SMTP_APP_PASSWORD.replace(/ /g, '')
    : '';

  if (!user || !pass) {
    throw configurationError(
      'Set SMTP_USER and SMTP_APP_PASSWORD in this terminal.',
    );
  }

  if (
    user.length > 254 ||
    !/^[a-z0-9]+(?:\.[a-z0-9]+)*@gmail\.com$/.test(user)
  ) {
    throw configurationError(
      'SMTP_USER must be your project Gmail address.',
    );
  }

  if (!/^[a-z0-9]{16}$/i.test(pass)) {
    throw configurationError(
      'Use the 16-character Google app password.',
    );
  }

  return createTransport(
    {
      host: 'smtp.gmail.com',
      port: 465,
      secure: true,
      auth: { user, pass },
      tls: {
        minVersion: 'TLSv1.2',
        rejectUnauthorized: true,
      },
      connectionTimeout: 15000,
      greetingTimeout: 10000,
      socketTimeout: 20000,
      dnsTimeout: 10000,
      logger: false,
      debug: false,
      disableFileAccess: true,
      disableUrlAccess: true,
    },
    {
      from: {
        name: 'Penguin Search',
        address: user,
      },
    },
  );
}

module.exports = { createMailTransport };