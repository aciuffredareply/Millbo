const archiver = require('archiver');
const fs = require('fs');
const path = require('path');

const distPath = path.join(__dirname, '..', 'dist');
const output = fs.createWriteStream(path.join(distPath, 'production-management.zip'));
const archive = archiver('zip', { zlib: { level: 9 } });

output.on('close', () => process.exit(0));
archive.on('error', (err) => { console.error(err); process.exit(1); });

archive.pipe(output);
archive.glob('**/*', { cwd: distPath, ignore: ['production-management.zip'] });
archive.finalize();
