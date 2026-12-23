const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { join } = require('node:path');
const { copyFile } = require('node:fs/promises');

// Files copied through Finder/File Provider can carry resource-fork metadata
// that codesign rejects. Strip it from the generated bundle before signing.
module.exports = async (context) => {
  if (context.electronPlatformName === 'darwin') {
    if (!process.env.MOVIESYNC_BUILD_CONFIG) {
      throw new Error('Use npm run dist:mac so the client configuration is included.');
    }
    const bundle = join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
    const resources = join(bundle, 'Contents', 'Resources');
    // Clean Electron first.
    await promisify(execFile)('/usr/bin/xattr', ['-cr', bundle]);
    await copyFile(process.env.MOVIESYNC_BUILD_CONFIG, join(resources, 'client-config.json'));
  }
};
