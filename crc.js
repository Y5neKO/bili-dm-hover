// CRC32 哈希还原 UID 算法 (移植自 qianjiachun/bilibili-danmaku-tracker 的 rainbow 实现)
// B站弹幕 midHash 低 32 位 = UID 十进制字符串的标准 CRC32(带 final xor)
// crack 返回所有候选 UID(升序枚举位数),CRC32 弱碰撞会多出假候选,由上层过滤

function make_crc32_cracker() {
  const POLY = 0xedb88320;
  const crc32_table = new Uint32Array(256);

  for (let i = 0; i < 256; i++) {
    let crc = i;
    for (let _ = 0; _ < 8; _++) {
      crc = (crc & 1) ? (((crc >>> 1) ^ POLY) >>> 0) : (crc >>> 1);
    }
    crc32_table[i] = crc;
  }

  function update_crc(by, crc) {
    return ((crc >>> 8) ^ crc32_table[(crc & 0xff) ^ by]) >>> 0;
  }

  function compute(arr, init) {
    let crc = init || 0;
    for (let i = 0; i < arr.length; i++) {
      crc = update_crc(arr[i], crc);
    }
    return crc;
  }

  // rainbow_0[i] = crc(init=0, 十进制数字符串 of i), 0 <= i < 100000
  const rainbow_0 = new Uint32Array(100000);
  const digitsCache = new Array(100000);
  for (let i = 0; i < 100000; i++) {
    const arr = [].slice.call(String(i)).map(Number);
    digitsCache[i] = arr;
    rainbow_0[i] = compute(arr);
  }

  // rainbow_1[prefix] = 线性变换: crc 寄存器空转 5 个 0x00 字节(注意是字节值 0,不是 '0')
  const rainbow_1 = rainbow_0.map(function (crc) {
    return compute([0, 0, 0, 0, 0], crc);
  });

  // 按 crc 高 16 位建立索引,加速精确查找
  const rainbow_pos = new Uint32Array(65537);
  const rainbow_hash = new Uint32Array(200000);
  for (let i = 0; i < rainbow_0.length; i++) {
    rainbow_pos[rainbow_0[i] >>> 16]++;
  }
  for (let i = 1; i <= 65536; i++) {
    rainbow_pos[i] += rainbow_pos[i - 1];
  }
  for (let i = 0; i <= rainbow_0.length; i++) {
    const po = --rainbow_pos[rainbow_0[i] >>> 16];
    rainbow_hash[po << 1] = rainbow_0[i];
    rainbow_hash[po << 1 | 1] = i;
  }

  function lookup(crc) {
    const results = [];
    const first = rainbow_pos[crc >>> 16];
    const last = rainbow_pos[1 + (crc >>> 16)];
    for (let i = first; i < last; i++) {
      if (rainbow_hash[i << 1] === crc) results.push(rainbow_hash[i << 1 | 1]);
    }
    return results;
  }

  /**
   * 还原候选 UID 列表
   * @param {string} uidHash B站弹幕 midHash(10位 hex)
   * @param {number} max_digit UID 最大位数
   * @returns {number[]} 候选 UID 列表(按位数升序)
   */
  function crack(maincrc, max_digit) {
    const results = [];
    maincrc = (~maincrc) >>> 0; // 隐式截断低 32 位:midHash 低 32 位即目标 CRC
    let basecrc = 0xffffffff;

    for (let ndigits = 1; ndigits <= max_digit; ndigits++) {
      basecrc = update_crc(0x30, basecrc);
      if (ndigits < 6) {
        const first_uid = Math.pow(10, ndigits - 1);
        const last_uid = Math.pow(10, ndigits);
        for (let uid = first_uid; uid < last_uid; uid++) {
          if (maincrc === ((basecrc ^ rainbow_0[uid]) >>> 0)) {
            results.push(uid);
          }
        }
      } else {
        const first_prefix = Math.pow(10, ndigits - 6);
        const last_prefix = Math.pow(10, ndigits - 5);
        for (let prefix = first_prefix; prefix < last_prefix; prefix++) {
          const rem = (maincrc ^ basecrc ^ rainbow_1[prefix]) >>> 0;
          const items = lookup(rem);
          for (const z of items) {
            results.push(prefix * 100000 + z);
          }
        }
      }
    }
    return results;
  }

  return { crack };
}

const _cracker = make_crc32_cracker();

function crackUid(uidHash, maxDigit = 10) {
  let maincrc;
  try {
    maincrc = parseInt(uidHash, 16);
  } catch (e) {
    return [];
  }
  if (isNaN(maincrc)) return [];
  return _cracker.crack(maincrc, maxDigit);
}
