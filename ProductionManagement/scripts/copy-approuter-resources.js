const fs = require('fs');
const path = require('path');

const distPath = path.join(__dirname, '..', 'dist');
const targetPath = path.join(__dirname, '..', 'approuter', 'resources', 'productionmanagement');

function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (entry.name === 'production-management.zip') continue;
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDir(srcPath, destPath);
    } else {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

fs.rmSync(targetPath, { recursive: true, force: true });
copyDir(distPath, targetPath);
console.log('Copied dist to approuter/resources/productionmanagement');
