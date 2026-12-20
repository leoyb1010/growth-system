const express = require('express');
const { authenticate, injectAccessContext, requireAdmin } = require('../middleware/auth');
const controller = require('../controllers/popoBotController');

const router = express.Router();
router.get('/webhook', controller.webhook);
router.post('/webhook', controller.webhook);
router.get('/status', authenticate, injectAccessContext, requireAdmin, controller.status);
module.exports = router;
