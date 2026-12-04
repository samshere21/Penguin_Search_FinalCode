// Isolated report-component test harness.
// Never imported by server.js.

const express = require('express');

const {
  createReportRoutes,
} = require('../routes/reportRoutes');

const {
  notFoundHandler,
  errorHandler,
} = require('../middleware/errorHandlers');

function createApp(repository) {
  const app = express();

  app.use(
    '/api/reports',
    createReportRoutes(repository),
  );

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

module.exports = createApp(
  require('../repositories/reportRepository'),
);

module.exports.createApp = createApp;