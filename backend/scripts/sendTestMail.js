const {
  createMailTransport,
} = require('../config/mailTransport');

const {
  explainMailError,
} = require('./checkMail');

const {
  isAllowedUniversityEmail,
} = require('../validation/authValidation');

async function sendTestMail({
  env = process.env,
  makeTransport = createMailTransport,
} = {}) {
  const recipient = typeof env.MAIL_TEST_TO === 'string'
    ? env.MAIL_TEST_TO.trim().toLowerCase()
    : '';

  if (!isAllowedUniversityEmail(recipient)) {
    const error = new Error(
      'Set MAIL_TEST_TO to your own @student.ysu.edu or @ysu.edu address.',
    );

    error.code = 'INVALID_TEST_RECIPIENT';
    throw error;
  }

  const transport = makeTransport({ env });

  try {
    const info = await transport.sendMail({
      to: { address: recipient },

      subject: 'Penguin Search - email delivery test',

      text: [
        'Penguin Search email delivery test',
        '',
        'This message was sent from your local Penguin Search backend to test email delivery.',
        '',
        'This is a student-project test message, not an account-verification email.',
        'It does not create or activate an account.',
        'No action is required.',
      ].join('\n'),
    });

    const accepted =
      Array.isArray(info.accepted) &&
      info.accepted.some(address =>
        typeof address === 'string' &&
        address.toLowerCase() === recipient,
      );

    if (
      !accepted ||
      (info.rejected && info.rejected.length > 0)
    ) {
      const error = new Error(
        'The mail server did not accept the test recipient.',
      );

      error.code = 'TEST_RECIPIENT_REJECTED';
      throw error;
    }

    return true;
  } finally {
    transport.close();
  }
}

if (require.main === module) {
  sendTestMail()
    .then(() => {
      console.log(
        'PASS: Gmail accepted the test email for delivery.',
      );

      console.log('Check your YSU inbox and Junk/Spam folder.');
    })
    .catch(error => {
      if (
        [
          'INVALID_TEST_RECIPIENT',
          'TEST_RECIPIENT_REJECTED',
        ].includes(error.code)
      ) {
        console.error('CHECK FAILED:', error.message);
      } else if (error.code === 'EENVELOPE') {
        console.error(
          'CHECK FAILED: Gmail rejected the sender or recipient. Check both addresses.',
        );
      } else {
        console.error('CHECK FAILED:', explainMailError(error));
      }

      process.exitCode = 1;
    });
}

module.exports = { sendTestMail };