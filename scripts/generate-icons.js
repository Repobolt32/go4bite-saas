const fs = require('fs');
const path = require('path');
const root = path.resolve(__dirname, '..');

const src512 = fs.existsSync(path.join(root, 'public', 'icons', 'icon-512x512.png'))
  ? path.join(root, 'public', 'icons', 'icon-512x512.png')
  : path.join(root, 'public', 'icon-512.png');

const src192 = fs.existsSync(path.join(root, 'public', 'icons', 'icon-192x192.png'))
  ? path.join(root, 'public', 'icons', 'icon-192x192.png')
  : path.join(root, 'public', 'icon-192.png');

fs.copyFileSync(src512, path.join(root, 'electron', 'assets', 'icon.png'));
fs.copyFileSync(src192, path.join(root, 'electron', 'assets', 'tray-icon.png'));

console.log('Icons copied to electron/assets/');
