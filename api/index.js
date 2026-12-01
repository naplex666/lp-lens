// Vercel serverless entrypoint: re-exports the Express app from server.js
// (all routes, including the /api/coingecko/* proxy, run through it).
module.exports = require('../server.js');
