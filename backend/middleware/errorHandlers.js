function notFoundHandler(req, res) {
  return res.status(404).json({
    error: {
      code: 'ROUTE_NOT_FOUND',
      message: 'API route not found.',
    },
  });
}

function errorHandler(error, req, res, next) {
  if (res.headersSent) {
    return next(error);
  }

  const requestedStatus = error?.status ?? error?.statusCode;
  const isClientError =
    Number.isInteger(requestedStatus) &&
    requestedStatus >= 400 &&
    requestedStatus < 500;

  return res.status(isClientError ? requestedStatus : 500).json({
    error: {
      code: isClientError ? 'INVALID_REQUEST' : 'INTERNAL_ERROR',
      message: isClientError
        ? 'The request could not be processed.'
        : 'An unexpected server error occurred.',
    },
  });
}

module.exports = { notFoundHandler, errorHandler };
