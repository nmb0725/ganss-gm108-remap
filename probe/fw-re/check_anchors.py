#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""probe/fw-re/check_anchors.py — 固件反汇编开工前的输入完整性与锚点核验 (纯标准库, 只读).

核验《工作安排-固件反汇编深挖-2026-11-30.md》§2 全部声明的锚点, 每条输出
  PASS/FAIL  偏移  实际字节  期望说明
任何一条 FAIL 都说明输入镜像或文档锚点有误, 后续分析不得开工。
本脚本只读 firmware/extracted/ 下文件, 不写固件、不触碰任何硬件。
"""
import hashlib
import os
import re
import struct
import sys

ROOT = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..'))
FW = os.path.join(ROOT, 'firmware', 'extracted')
BIN = os.path.join(FW, 'SN32F240B_32.bin')
HEX = os.path.join(FW, 'SN32F240B_32.hex')
BOOT = os.path.join(FW, 'RCDATA4000_ISPboot_SN32F24xB_64KB.bin')
INI = os.path.join(FW, 'UISettings_02.ini')

fails = 0


def report(ok, label, detail=''):
    global fails
    if not ok:
        fails += 1
    print(('PASS ' if ok else 'FAIL ') + label + ('  | ' + detail if detail else ''))


def hx(data, off, n):
    return data[off:off + n].hex(' ').upper()


def find_all(data, pattern):
    out, i = [], 0
    while True:
        i = data.find(pattern, i)
        if i < 0:
            return out
        out.append(i)
        i += 1


def main():
    blob = open(BIN, 'rb').read()
    report(len(blob) == 0x10000, 'bin size 0x10000', 'actual %d' % len(blob))
    print('INFO sha256(SN32F240B_32.bin) = ' + hashlib.sha256(blob).hexdigest())

    # --- 向量表 ---
    sp, reset = struct.unpack_from('<II', blob, 0)
    report(sp == 0x200012E0, 'initial SP @0x0000', 'got 0x%08X' % sp)
    report(reset == 0x00005ED5, 'Reset_Handler @0x0004', 'got 0x%08X (thumb=%d)' % (reset, reset & 1))
    nmi, hf, other = struct.unpack_from('<III', blob, 8)
    print('INFO vectors: NMI=0x%08X HardFault=0x%08X SVCall?@0x10=0x%08X' % (nmi, hf, other))

    # --- USB/HID 描述符锚点 (文档逐条) ---
    for pat, want in [(bytes.fromhex('450C0680'), {0x8520, 0x9004}),
                      (bytes.fromhex('05010906'), {0x852A, 0x85B4}),
                      (bytes.fromhex('050C0901'), {0x857C, 0x861C})]:
        got = set(find_all(blob, pat))
        report(want <= got, 'pattern %s covers doc offsets' % pat.hex().upper(),
               'doc=%s found=%s' % (sorted(hex(x) for x in want), sorted(hex(x) for x in got)))

    # --- 消费者查表区初览 ---
    print('INFO bytes @0x88F4..0x8934: ' + hx(blob, 0x88F4, 0x40))

    # --- AA 55 尾标结构 ---
    aa55 = find_all(blob, b'\xAA\x55')
    near = [x for x in aa55 if 0x9000 <= x < 0x9500]
    print('INFO AA55 offsets in 0x9000..0x9500: ' + ' '.join(hex(x) for x in near))
    report((0x933E - 0x90BE) == 0x280 and blob[0x90BE:0x90C0] == b'\xAA\x55' and blob[0x933E:0x9340] == b'\xAA\x55',
           '0x90BE..0x933E 间距=0x280(640B) 且均为 AA 55',
           'gap=0x%X' % (0x933E - 0x90BE))
    row = [0x937E, 0x93BE, 0x93FE, 0x943E, 0x947E]
    ok = all(blob[o:o + 2] == b'\xAA\x55' for o in row)
    deltas = sorted({row[i + 1] - row[i] for i in range(len(row) - 1)})
    report(ok, '0x937E..0x947E 五点 AA 55', 'deltas=%s' % deltas)

    # --- 空闲区与固件尾标记 ---
    blank = blob[0xB000:0xF000]
    report(set(blank) <= {0xFF}, '0xB000..0xEFFF 全 0xFF', 'distinct=%s' % sorted(hex(b) for b in set(blank)))
    print('INFO bytes @0xFFF0..0xFFFF: ' + hx(blob, 0xFFF0, 16))

    # --- hex 与 bin 一致性 (Intel HEX 重建 0..0xFFFF) ---
    mem = bytearray(b'\xFF' * 0x10000)
    base = 0
    nrec = 0
    for line in open(HEX, 'r', encoding='ascii').read().splitlines():
        if not line.startswith(':'):
            continue
        rec = bytes.fromhex(line[1:])
        ln, typ = rec[0], rec[3]
        if sum(rec) & 0xFF != 0:
            report(False, 'hex record checksum bad: ' + line[:20])
        if typ == 0x04:
            base = struct.unpack('>H', rec[4:6])[0] << 16
        elif typ == 0x00:
            a = base + struct.unpack('>H', rec[1:3])[0]
            mem[a:a + ln] = rec[4:4 + ln]
            nrec += 1
        elif typ == 0x01:
            break
    if bytes(mem) == blob:
        report(True, 'Intel HEX 重建 == bin (%d 条数据记录)' % nrec)
    else:
        diff = [i for i in range(0x10000) if mem[i] != blob[i]]
        runs = []
        for i in diff:
            if runs and i == runs[-1][1] + 1:
                runs[-1][1] = i
            else:
                runs.append([i, i])
        report(False, 'Intel HEX 重建 != bin (%d 条数据记录, %d 字节差异, %d 段)' % (nrec, len(diff), len(runs)),
               '; '.join('0x%X..0X%X hex=%s bin=%s' % (a, b, hx(bytes(mem), a, min(b - a + 1, 8)),
                       hx(blob, a, min(b - a + 1, 8))) for a, b in runs[:8]))

    # --- ISP boot 与 ini ---
    boot = open(BOOT, 'rb').read()
    bsp, breset = struct.unpack_from('<II', boot, 0)
    print('INFO ISPboot vectors: SP=0x%08X Reset=0x%08X' % (bsp, breset))
    raw = open(INI, 'rb').read()
    ini = None
    for enc in ('utf-16', 'gbk', 'utf-8'):
        try:
            ini = raw.decode(enc)
            if 'CheckDeviceCmd' in ini:
                break
        except UnicodeError:
            continue
    m = re.search(r'CheckDeviceCmd\s*=\s*([0-9A-Fa-f]+)', ini)
    report(bool(m) and m.group(1).upper() == 'AA42895AFF7162CC', 'ini CheckDeviceCmd',
           m.group(1) if m else 'missing')
    print('INFO ini [SpecialPID] lines: ' + ' | '.join(
        l.strip() for l in ini.splitlines() if re.match(r'\s*(VID|PID|Count)', l, re.I)))

    print(('\nALL PASS (%d)' % (0 if fails else 0)) if not fails else '\n%d FAIL(S)' % fails)
    print('RESULT: ' + ('ANCHORS-OK' if not fails else 'ANCHORS-BAD'))
    return 1 if fails else 0


if __name__ == '__main__':
    sys.exit(main())
