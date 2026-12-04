const {
  createMailTransport,
} = require('../config/mailTransport');

async function checkMail(makeTransport = createMailTransport) {
  const transport = makeTransport();

  try {
    await transport.verify();
  } finally {
    transport.close();
  }
}

function explainMailError(error) {
  if (error.code === 'MAIL_CONFIGURATION_ERROR') {
    return error.message;
  }

  if (error.code === 'EAUTH') {
    return 'Gmail rejected the login. Check the project email and its app password.';
  }

  if (
    ['ETIMEDOUT', 'ECONNECTION', 'ESOCKET', 'EDNS']
      .includes(error.code)
  ) {
    return 'Could not establish a secure Gmail connection. Check internet access and Google security alerts.';
  }

  return 'Email connection check failed. Keep credentials private and share this message.';
}

if (require.main === module) {
  checkMail()
    .then(() => {
      console.log(
        'PASS: Gmail connection and authentication succeeded.',
      );
      console.log('No email was sent.');
    })
    .catch(error => {
      // Avoid printing raw SMTP responses or credential-bearing objects.
      console.error('CHECK FAILED:', explainMailError(error));
      process.exitCode = 1;
    });
}

module.exports = {
  checkMail,
  explainMailError,
};