const fs = require('node:fs');
const path = require('node:path');

const names = [
  'reports.test.js',
  'reportDate.test.js',
  'categoryLocation.test.js',
  'errorHandlers.test.js',
  'reportFilters.test.js',
  'postgresReports.test.js',
];

const before = "require('../server')";
const after = "require('../test-support/reportApp')";

// Check all files before changing any file.
const updates = names.map((name) => {
  const file = path.join(
    __dirname,
    '..',
    'test',
    name,
  );

  const text = fs.readFileSync(file, 'utf8');
  const count = text.split(before).length - 1;

  // Running this script again is safe.
  if (count === 0 && text.includes(after)) {
    return null;
  }

  if (count !== 1) {
    throw new Error(
      `Unexpected import in ${name}; no files changed.`,
    );
  }

  return {
    file,
    text: text.replace(before, after),
  };
});

for (const update of updates) {
  if (update) {
    fs.writeFileSync(
      update.file,
      update.text,
      'utf8',
    );
  }
}

console.log(
  'Report component test imports updated. Assertions preserved.',
);