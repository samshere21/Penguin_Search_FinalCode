const express = require('express');
const { createAdminRoutes } = require('./routes/adminRoutes');
const { createAuthRoutes } = require('./routes/authRoutes');
const { createReportRoutes } = require('./routes/reportRoutes');
const { createPostgresReportRepository } = require('./repositories/postgresReportRepository');
const { createClaimRoutes } = require('./routes/claimRoutes');
const { createClaimReviewRoutes } = require('./routes/claimReviewRoutes');
const { createHandoffRoutes } = require('./routes/handoffRoutes');
const { createReportPhotos } = require('./routes/reportPhotos');
const loginService = require('./services/loginService');
const { notFoundHandler, errorHandler } = require('./middleware/errorHandlers');

const { createSignupRoutes } = require('./routes/signupRoutes');

const database = {
  connect: (...args) => require('./db').connect(...args),
  query: (...args) => require('./db').query(...args),
};

const postgresReports = createPostgresReportRepository(database);

function requireMember(req, res, next) {
  const user = req.auth.user;
  if (user && (user.appRole === 'member' || user.appRole === undefined)) return next();
  return res.status(403).json({
    error: { code: 'MEMBER_REQUIRED', message: 'Use your student sign-in for this action.' },
  });
}

function createApp(
  repository = postgresReports,
  authentication = loginService,
  writeDatabase = database,
  photoDir,
) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', false);

  const { router, requireAuth } = createAuthRoutes(authentication);

  app.get('/health', (req, res) => {
    res.json({ status: 'ok', service: 'penguin-search-backend' });
  });

  app.use('/api/auth', router, createSignupRoutes(writeDatabase));
  app.use('/api/admin', requireAuth, createAdminRoutes(writeDatabase, photoDir));

  app.use(
    '/api/claims',
    requireAuth,
    requireMember,
    createClaimRoutes(writeDatabase),
    createClaimReviewRoutes(writeDatabase),
    createHandoffRoutes(writeDatabase),
    require('./routes/claimChatRoutes').createClaimChatRoutes(writeDatabase),
  );

  app.use(
    '/api/reports',
    requireAuth,
    requireMember,
    require('./routes/reportModeration').createFlagRoutes(writeDatabase),
    require('./routes/editReportRoutes').createEditReportRoutes(writeDatabase),
    createReportPhotos(writeDatabase, photoDir),
    createReportRoutes(repository),
  );

  app.use('/api/me', requireAuth, requireMember);
  app.get('/api/me/attention', require('./routes/attention').attentionSummary(writeDatabase));

  app.get('/api/me/reports', async (req, res) => {
    const view = req.query.view ?? 'active';

    if (!['active', 'history'].includes(view)) {
      return res.status(400).json({
        error: { code: 'INVALID_VIEW', message: 'view must be active or history.' },
      });
    }

    const reports = await repository.findMyReports(req.auth.user.id, view);
    res.json({ count: reports.length, reports });
  });

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}

const app = createApp();

if (require.main === module) {
  app.listen(3000, '127.0.0.1', () => {
    console.log('Backend running at http://127.0.0.1:3000');
    console.log('Report storage: PostgreSQL; report access requires sign-in.');
  });
}

module.exports = app;
module.exports.createApp = createApp;