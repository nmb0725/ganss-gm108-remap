'use strict';
// 零依赖纯 JS SQLite 3 只读解析器 (用于导入老软件 .gkdb, 无需 node:sqlite 或原生模块)。
// 支持标准 Table B-Tree (interior 0x05 / leaf 0x0d) 与溢出页重组。
const fs = require('fs');

const MAGIC = 'SQLite format 3\0';

function readVarint(buf, pos) {
  let val = 0n;
  for (let i = 0; i < 8; i++) {
    const b = buf[pos + i];
    val = (val << 7n) | BigInt(b & 0x7f);
    if ((b & 0x80) === 0) return { val: Number(val), len: i + 1 };
  }
  const b = buf[pos + 8];
  val = (val << 8n) | BigInt(b);
  return { val: Number(BigInt.asIntN(64, val)), len: 9 };
}

function readSignedBE(buf, pos, len) {
  let v = 0n;
  for (let i = 0; i < len; i++) v = (v << 8n) | BigInt(buf[pos + i]);
  return Number(BigInt.asIntN(len * 8, v));
}

function decodeText(buf, enc) {
  if (enc === 2) return buf.toString('utf16le');
  if (enc === 3) {
    const swapped = Buffer.from(buf);
    swapped.swap16();
    return swapped.toString('utf16le');
  }
  return buf.toString('utf8');
}

function parseRecord(payload, textEncoding) {
  const h = readVarint(payload, 0);
  const headerEnd = h.val;
  let pos = h.len;
  const types = [];
  while (pos < headerEnd) {
    const st = readVarint(payload, pos);
    types.push(st.val);
    pos += st.len;
  }
  let dataPos = headerEnd;
  const vals = [];
  for (const t of types) {
    if (t === 0) { vals.push(null); }
    else if (t === 1) { vals.push(readSignedBE(payload, dataPos, 1)); dataPos += 1; }
    else if (t === 2) { vals.push(readSignedBE(payload, dataPos, 2)); dataPos += 2; }
    else if (t === 3) { vals.push(readSignedBE(payload, dataPos, 3)); dataPos += 3; }
    else if (t === 4) { vals.push(readSignedBE(payload, dataPos, 4)); dataPos += 4; }
    else if (t === 5) { vals.push(readSignedBE(payload, dataPos, 6)); dataPos += 6; }
    else if (t === 6) { vals.push(readSignedBE(payload, dataPos, 8)); dataPos += 8; }
    else if (t === 7) { vals.push(payload.readDoubleBE(dataPos)); dataPos += 8; }
    else if (t === 8) { vals.push(0); }
    else if (t === 9) { vals.push(1); }
    else if (t >= 12) {
      const len = (t % 2 === 0) ? (t - 12) / 2 : (t - 13) / 2;
      const slice = payload.subarray(dataPos, dataPos + len);
      vals.push(t % 2 === 0 ? Buffer.from(slice) : decodeText(slice, textEncoding));
      dataPos += len;
    } else {
      vals.push(null);
    }
  }
  return vals;
}

function splitTopLevelCommas(str) {
  const parts = [];
  let depth = 0, quote = null, cur = '';
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (quote) {
      cur += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`' || ch === '[') {
      quote = ch === '[' ? ']' : ch;
      cur += ch;
      continue;
    }
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    else if (ch === ',' && depth === 0) {
      parts.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

function parseCreateTableColumns(sql) {
  if (!sql) return [];
  const start = sql.indexOf('(');
  const end = sql.lastIndexOf(')');
  if (start < 0 || end <= start) return [];
  const inner = sql.slice(start + 1, end);
  const cols = [];
  for (const item of splitTopLevelCommas(inner)) {
    if (/^(PRIMARY\s+KEY|UNIQUE|CHECK|FOREIGN\s+KEY|CONSTRAINT)\b/i.test(item)) continue;
    const m = item.match(/^(?:"([^"]+)"|`([^`]+)`|\[([^\]]+)\]|([A-Za-z_][A-Za-z0-9_$]*))/);
    if (m) cols.push(m[1] || m[2] || m[3] || m[4]);
  }
  return cols;
}

function readSqliteTables(input) {
  const buf = Buffer.isBuffer(input) ? input : fs.readFileSync(input);
  if (buf.length < 100 || buf.subarray(0, 16).toString('ascii') !== MAGIC) {
    throw new Error('不是有效的 SQLite 3 数据库文件 (.gkdb)');
  }
  let pageSize = buf.readUInt16BE(16);
  if (pageSize === 1) pageSize = 65536;
  const reserved = buf[20];
  const usableSize = pageSize - reserved;
  const textEncoding = buf.readUInt32BE(56);

  const pageSlice = pg => {
    const off = (pg - 1) * pageSize;
    if (off < 0 || off + pageSize > buf.length) throw new Error(`SQLite 页号越界: ${pg}`);
    return buf.subarray(off, off + pageSize);
  };

  const readPayload = (page, cellOff, totalLen) => {
    const X = usableSize - 35;
    if (totalLen <= X) return page.subarray(cellOff, cellOff + totalLen);
    const M = (((usableSize - 12) * 32 / 255) | 0) - 23;
    const K = M + ((totalLen - M) % (usableSize - 4));
    const localLen = K <= X ? K : M;
    const chunks = [page.subarray(cellOff, cellOff + localLen)];
    let remaining = totalLen - localLen;
    let nextPg = page.readUInt32BE(cellOff + localLen);
    let hops = 0;
    while (remaining > 0 && nextPg !== 0) {
      if (++hops > 10000) throw new Error('SQLite 溢出页循环');
      const op = pageSlice(nextPg);
      const take = Math.min(remaining, usableSize - 4);
      chunks.push(op.subarray(4, 4 + take));
      remaining -= take;
      nextPg = op.readUInt32BE(0);
    }
    return Buffer.concat(chunks, totalLen);
  };

  const scanTable = (rootPage, outRows = []) => {
    const page = pageSlice(rootPage);
    const hdrOff = rootPage === 1 ? 100 : 0;
    const ptype = page[hdrOff];
    const cellCount = page.readUInt16BE(hdrOff + 3);
    const ptrArrayStart = hdrOff + (ptype === 0x05 ? 12 : 8);

    if (ptype === 0x05) {
      for (let i = 0; i < cellCount; i++) {
        const ptr = page.readUInt16BE(ptrArrayStart + i * 2);
        const childPg = page.readUInt32BE(ptr);
        scanTable(childPg, outRows);
      }
      const rightMost = page.readUInt32BE(hdrOff + 8);
      if (rightMost) scanTable(rightMost, outRows);
      return outRows;
    }

    if (ptype !== 0x0d) throw new Error(`不支持的 SQLite B-Tree 页类型: 0x${ptype.toString(16)}`);
    for (let i = 0; i < cellCount; i++) {
      const ptr = page.readUInt16BE(ptrArrayStart + i * 2);
      const lenInfo = readVarint(page, ptr);
      const rowidInfo = readVarint(page, ptr + lenInfo.len);
      const payload = readPayload(page, ptr + lenInfo.len + rowidInfo.len, lenInfo.val);
      outRows.push({ rowid: rowidInfo.val, values: parseRecord(payload, textEncoding) });
    }
    return outRows;
  };

  const masterRows = scanTable(1);
  const tables = {};
  for (const r of masterRows) {
    const [type, name, , rootpage, sql] = r.values;
    if (type !== 'table' || !rootpage || !name || String(name).startsWith('sqlite_')) continue;
    const cols = parseCreateTableColumns(sql);
    const rawRows = scanTable(rootpage);
    tables[name] = rawRows.map(rr => {
      const obj = {};
      for (let i = 0; i < cols.length; i++) obj[cols[i]] = rr.values[i] !== undefined ? rr.values[i] : null;
      return obj;
    });
  }
  return tables;
}

module.exports = { readSqliteTables, parseCreateTableColumns };
