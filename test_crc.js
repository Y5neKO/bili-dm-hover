// crc.js 正确性验证脚本(node 直接跑)
const zlib = require('zlib');
const code = require('fs').readFileSync(__dirname + '/crc.js', 'utf8');
eval(code);

const uids = ['2', '1234567', '98765432', '3456789012'];
let ok = true;
for (const uid of uids) {
  // B站规则: midHash 低 32 位 = 标准CRC32(uid字符串), 高位字节为附加盐(crack 忽略)
  const crc = zlib.crc32(Buffer.from(uid));
  const hash = 'ab' + crc.toString(16).padStart(8, '0');
  const t = Date.now();
  const r = crackUid(hash);
  const hit = r.includes(parseInt(uid));
  ok = ok && hit;
  const extra = r.length > 6 ? ('(+' + (r.length - 6) + ')') : '';
  console.log(uid, hash, '->', JSON.stringify(r.slice(0, 6)), extra, hit ? 'OK' : 'FAIL', (Date.now() - t) + 'ms');
}
console.log(ok ? 'ALL OK' : 'FAIL');
