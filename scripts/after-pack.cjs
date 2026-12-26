const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { join } = require('node:path');
const { copyFile, cp, mkdir } = require('node:fs/promises');

// Files copied through Finder/File Provider can carry resource-fork metadata
// that codesign rejects. Strip it from the generated bundle before signing.
module.exports = async (context) => {
  const platform = context.electronPlatformName;
  const arch = require('electron-builder').Arch[context.arch];
  const target = platform + '_' + arch;
  let resources = join(context.appOutDir, 'resources');
  const { acquireVlc, acquireWindowsVlc } = await import('./vlc-bundle.js');
  if (platform === 'darwin') {
    if (!process.env.MOVIESYNC_BUILD_CONFIG) {
      throw new Error('Use npm run dist:mac so the client configuration is included.');
    }
    const bundle = join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
    resources = join(bundle, 'Contents', 'Resources');
    // Clean Electron first.
    await promisify(execFile)('/usr/bin/xattr', ['-cr', bundle]);
    await copyFile(process.env.MOVIESYNC_BUILD_CONFIG, join(resources, 'client-config.json'));
    const vlc = await acquireVlc(arch);
    await promisify(execFile)('/usr/bin/ditto', ['--noqtn', vlc, join(resources, 'VLC.app')]);
    return; // macOS runs the bundled VLC app directly.
  } else if (platform === 'win32') {
    const vlc = await acquireWindowsVlc();
    try { await cp(vlc.folder, join(resources, 'VLC'), { recursive: true }); }
    finally { await vlc.cleanup(); }
  }
  // Keep the target architecture's native library outside app.asar.
  const dest = join(resources, 'koffi');
  await mkdir(dest, { recursive: true });
  for (const file of ['index.js', 'package.json', 'LICENSE.txt', 'indirect.js']) {
    await copyFile(join('node_modules', 'koffi', file), join(dest, file));
  }
  await cp(join('node_modules', 'koffi', 'build', 'koffi', target), join(dest, 'build', 'koffi', target), { recursive: true });
};
