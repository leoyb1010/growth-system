const fs = require('fs');

const SYSTEM_CHROME_EXECUTABLE = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

/**
 * Resolve Puppeteer's dedicated Chrome for Testing binary.
 *
 * Never let backend rendering or audit scripts reuse the user's daily Chrome:
 * macOS registers every running copy under the same bundle id, so a leaked
 * headless process can steal normal http/https open events.
 */
async function getAutomationExecutablePath(puppeteer) {
  // Puppeteer 25 resolves this asynchronously; await also supports older releases.
  const executablePath = await puppeteer.executablePath();
  if (!executablePath || !fs.existsSync(executablePath)) {
    throw new Error(
      `Puppeteer 专用 Chrome for Testing 未安装（期望路径：${executablePath || 'unknown'}）。`
      + '请在 backend 目录运行：npx puppeteer browsers install chrome',
    );
  }

  const resolved = fs.realpathSync(executablePath);
  if (resolved === SYSTEM_CHROME_EXECUTABLE || resolved.includes('/Google Chrome.app/Contents/MacOS/Google Chrome')) {
    throw new Error('拒绝使用本机日用 Google Chrome 执行无头自动化；请安装 Chrome for Testing');
  }
  return executablePath;
}

async function automationLaunchOptions(puppeteer, options = {}) {
  return {
    ...options,
    executablePath: await getAutomationExecutablePath(puppeteer),
  };
}

module.exports = { automationLaunchOptions, getAutomationExecutablePath, SYSTEM_CHROME_EXECUTABLE };
