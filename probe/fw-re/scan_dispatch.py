#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""probe/fw-re/scan_dispatch.py — 用字节模式定位 HID 命令分发链 (纯标准库, 只读).

思路: HID 命令分发器必然对 [1] 字节做一系列 compare。ARMv6-M Thumb-1 的
`CMP Rn,#imm8` 编码固定为 00101 Rn imm8 (= w & 0xF800 == 0x2800), 所以
已知命令码 0x02/0x11/0x15/0x17/0x18/0xAB/0xF0 ... 的立即数会原样出现在代码里。
把同一 64 字节窗口内出现 >=N 个不同命令码的位置找出来, 就是候选分发链。

同时扫描:
  - CMP Rn,Rm  (0100001010 Rm Rn, w & 0xFFC0 == 0x4280)
  - TBB/TBH [PC,Rm] 跳转表引导 (0xE8Dx / 0xE8Fx 一类, 低置信, 仅作线索)

输出: 文本表 + probe/fw-re/scan_dispatch.json
红线: 只读 firmware/extracted/, 不碰硬件, 不改 app/。
"""
import hashlib
import json
import os
import sys

ROOT = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..'))
BIN = os.path.join(ROOT, 'firmware', 'extracted', 'SN32F240B_32.bin')
OUT = os.path.join(ROOT, 'probe', 'fw-re', 'scan_dispatch.json')

CODE_LO, CODE_HI = 0x0000, 0x8000   # 代码+常量区 (0x8000 之后是描述符/表/默认区)
WINDOW = 64                          # 聚类窗口 (字节)
MIN_KINDS = 4                        # 窗口内至少出现几种不同命令码才算候选

# 抓包已确认/疑似出现过的 [1] 命令码
CMDS = {
    0x02: '会话状态/收尾',
    0x04: '(疑似) [0] 通道字本身',
    0x05: '只读查询 (应答 [4] 随机)',
    0x0A: '未知名',
    0x11: '键位段',
    0x13: '灯效段',
    0x15: '宏库段',
    0x17: '宏参数段 (首字节 0x0a)',
    0x18: '心跳',
    0x19: '未知名',
    0xAB: '握手',
    0xF0: '宏提交',
}


def u16(img, off):
    return img[off] | (img[off + 1] << 8)


def scan_cmp_imm(img):
    out = []
    for a in range(CODE_LO, CODE_HI - 1, 2):
        w = u16(img, a)
        if (w & 0xF800) == 0x2800:
            out.append((a, (w >> 8) & 7, w & 0xFF))
    return out


def scan_cmp_reg(img):
    out = []
    for a in range(CODE_LO, CODE_HI - 1, 2):
        w = u16(img, a)
        if (w & 0xFFC0) == 0x4280:
            out.append((a, w & 7, (w >> 3) & 7))
    return out


def scan_jump_table_bootstrap(img):
    """TBB/TBH [PC,Rm] 引导: 0xE8Dx / 0xE8Fx 形态 (低置信线索)."""
    out = []
    for a in range(CODE_LO, CODE_HI - 1, 2):
        w = u16(img, a)
        if (w & 0xFFE0) in (0xE8D0, 0xE8F0):
            out.append(a)
    return out


def decode_bl(img, a):
    """若 a 处是 Thumb BL/BLX(32-bit), 返回目标地址; 否则 None."""
    w1, w2 = u16(img, a), u16(img, a + 2)
    if (w1 & 0xF800) != 0xF000 or (w2 & 0xD000) != 0xD000:
        return None
    s = (w1 >> 10) & 1
    j1 = (w2 >> 13) & 1
    j2 = (w2 >> 11) & 1
    i1 = 0 if (j1 ^ s) else 1
    i2 = 0 if (j2 ^ s) else 1
    imm = (s << 24) | (i1 << 23) | (i2 << 22) | ((w1 & 0x3FF) << 12) | ((w2 & 0x7FF) << 1)
    if s:
        imm -= 1 << 25
    return (a + 4 + imm) & 0xFFFFFFFF


def scan_calls(img):
    """全代码区 BL 扫描 -> {目标: [调用点]}"""
    calls = {}
    a = CODE_LO
    while a < CODE_HI - 3:
        t = decode_bl(img, a)
        if t is not None:
            calls.setdefault(t, []).append(a)
            a += 4
        else:
            a += 2
    return calls


# --- 手工解出的分发表 (0x513E, switch on r4)。每行: 命令码, CMP 位置, handler 入口 ---
DISPATCH = [
    (0x05, 0x5152, 0x5198), (0x10, 0x5156, 0x519C), (0x11, 0x515A, 0x51A0),
    (0x12, 0x515E, 0x51AE), (0x13, 0x514C, 0x51B2), (0x14, 0x5164, 0x51C0),
    (0x15, 0x5168, 0x51C4), (0x16, 0x516C, 0x51D2), (0x17, 0x5146, 0x51D6),
    (0x18, 0x5178, 0x51F0), (0x19, 0x517C, 0x5200), (0xAB, 0x5180, 0x51E4),
    (0xE0, 0x5184, 0x51EC), (0xF0, 0x5172, 0x5210), (0xF1, 0x518A, 0x5218),
    (0xF2, 0x518E, 0x521C), (0xF3, 0x5192, 0x5220),
]

# handler 里传给 section_write 的固定目标常量 (从 LDR 文字池解出)
HANDLER_TARGET = {0x11: 0x930F, 0x13: 0x97BC, 0x15: 0xA3FC, 0x17: 0x90BC}

# 第二相位 switch (0x530E, switch on r5=cmd) 解出的每命令参数:
#   (cmd, 上限类型参数, flash 基址, 长度取值, 模式 r2, 是否清 pending 位)
#   长度 "cnt+1" = 主机块数+1 (含段头), "cnt" = 仅数据块; 模式 1 = 读, 2 = 写
SECOND_PHASE = [
    (0x05, 0x02, 0x9000, 'cnt+1', 1, False),
    (0x10, 0x0A, 0x90C0, 'cnt+1', 1, False),
    (0x11, 0x0A, 0x90C0, 'cnt', 2, True),
    (0x12, 0x14, 0x9340, 'cnt+1', 1, False),
    (0x13, 0x14, 0x9340, 'cnt', 2, True),
    (0x14, 0x30, 0x97C0, 'cnt+1', 1, False),
    (0x15, 0x31, 0x97C0, 'cnt', 2, True),
    (0x16, 0x01, 0x9080, 'cnt+1', 1, False),
    (0x17, 0x01, 0x9080, 'cnt', 2, True),
]

# 0x5114 (上限闸) 与 0x5104 (设置读源) / 0x5068 (flash->应答缓冲 的拷贝器) 的调用点证据
PHASE_EVIDENCE = {
    'guard': '0x5114: r2=report[8..9]; CMP r2,limit; BLE 继续, 否则清 state 返回 1 (拒绝)',
    'setSrc': '0x5104(r0=flashBase, r1=len, r2=mode): [0x200001F0]=r0, [0x200001F8]=r1, [0x200001E8]=r2',
    'reader': '0x5068: 每轮 r0=*(u32*)([0x200001F0]+i*4); report[i..i+3]=4 字节; 校验和累加; i 到 0x40 换块',
    'base': '0x9080/0x90C0/0x9000/0x9340/0x97C0 均为 flash 地址 (0x4FD4 处直接与 0x9080 比较可证)',
}


def find_literal_refs(img, value):
    """找出所有 'LDR Rt,[PC,#imm8*4]' 且文字池值 == value 的指令地址."""
    pool = {}
    for a in range(CODE_LO, CODE_HI - 3, 4):
        if struct_u32(img, a) == value:
            pool.setdefault(a, []).append(a)
    hits = []
    for a in range(CODE_LO, CODE_HI - 1, 2):
        w = u16(img, a)
        if (w & 0xF800) != 0x4800:
            continue
        base = (a + 4) & ~3
        tgt = base + (w & 0xFF) * 4
        if tgt in pool:
            hits.append((a, tgt))
    return hits


def struct_u32(img, a):
    return img[a] | (img[a + 1] << 8) | (img[a + 2] << 16) | (img[a + 3] << 24)


def verify_dispatch(img):
    """逐条自校: CMP 位置必须真是指令 CMP r4,#cmd, 否则说明解错了分支."""
    rows, bad = [], 0
    for cmd, cmp_addr, handler in DISPATCH:
        w = u16(img, cmp_addr)
        ok = (w == 0x2C00 | cmd)
        bad += 0 if ok else 1
        rows.append({
            'cmd': '%02X' % cmd,
            'cmpAddr': '0x%X' % cmp_addr,
            'cmpWord': '0x%04X' % w,
            'handlerAddr': '0x%X' % handler,
            'verified': ok,
        })
    return rows, bad


def cluster(hits):
    """把命令码命中的 CMP #imm8 按 64B 窗口聚合."""
    marks = [(a, imm) for a, rn, imm in hits if imm in CMDS]
    groups = []
    for a, imm in marks:
        if groups and a - groups[-1][0] <= WINDOW:
            groups[-1][1].append((a, imm))
            groups[-1][0] = a
        else:
            groups.append([a, [(a, imm)]])
    return [(g[0] - WINDOW, g[0], g[1]) for g in groups]


def annotate(img, a):
    """ARMv6-M Thumb-1 16-bit 解码 (覆盖全部分支/访存/数据处理格式) + BL."""
    w = u16(img, a)
    r = lambda x: 'r%d' % x
    if (w & 0xF800) == 0x0000:
        return 'LSLS %s,%s,#%d' % (r(w & 7), r((w >> 3) & 7), (w >> 6) & 0x1F)
    if (w & 0xF800) == 0x0800:
        return 'LSRS %s,%s,#%d' % (r(w & 7), r((w >> 3) & 7), (w >> 6) & 0x1F)
    if (w & 0xF800) == 0x1000:
        return 'ASRS %s,%s,#%d' % (r(w & 7), r((w >> 3) & 7), (w >> 6) & 0x1F)
    if (w & 0xFE00) in (0x1800, 0x1A00):
        op = 'ADDS' if (w & 0xFE00) == 0x1800 else 'SUBS'
        return '%s %s,%s,%s' % (op, r(w & 7), r((w >> 3) & 7), r((w >> 6) & 7))
    if (w & 0xFE00) in (0x1C00, 0x1E00):
        op = 'ADDS' if (w & 0xFE00) == 0x1C00 else 'SUBS'
        return '%s %s,%s,#%d' % (op, r(w & 7), r((w >> 3) & 7), (w >> 6) & 7)
    if (w & 0xE000) == 0x2000:
        op = ['MOVS', 'CMP', 'ADDS', 'SUBS'][(w >> 11) & 3]
        return '%s %s,#0x%02X' % (op, r((w >> 8) & 7), w & 0xFF)
    if (w & 0xFC00) == 0x4000:
        op = ['ANDS', 'EORS', 'LSLS', 'LSRS', 'ASRS', 'ADCS', 'SBCS', 'RORS',
              'TST', 'RSBS', 'CMP', 'CMN', 'ORRS', 'MULS', 'BICS', 'MVNS'][(w >> 6) & 0xF]
        return '%s %s,%s' % (op, r(w & 7), r((w >> 3) & 7))
    if (w & 0xFC00) == 0x4400:
        op = (w >> 8) & 3
        rd = (w & 7) | ((w >> 4) & 8)
        rm = (w >> 3) & 0xF
        if op == 3:
            return 'BLX/BX %s' % r(rm)
        return '%s %s,%s' % (['ADD', 'CMP', 'MOV'][op], r(rd), r(rm))
    if (w & 0xF800) == 0x4800:
        base = (a + 4) & ~3
        tgt = base + (w & 0xFF) * 4
        return 'LDR r%d,[pc,#%d] -> [0x%X] = 0x%08X' % (
            (w >> 8) & 7, (w & 0xFF) * 4, tgt, struct_u32(img, tgt))
    if (w & 0xFE00) in (0x5000, 0x5200, 0x5400, 0x5600, 0x5800, 0x5A00, 0x5C00, 0x5E00):
        op = {0x5000: 'STR', 0x5200: 'STRH', 0x5400: 'STRB', 0x5600: 'LDRSB',
              0x5800: 'LDR', 0x5A00: 'LDRH', 0x5C00: 'LDRB', 0x5E00: 'LDRSH'}[w & 0xFE00]
        return '%s %s,[%s,%s]' % (op, r(w & 7), r((w >> 3) & 7), r((w >> 6) & 7))
    if (w & 0xF800) in (0x6000, 0x6800, 0x7000, 0x7800, 0x8000, 0x8800):
        op = {0x6000: 'STR', 0x6800: 'LDR', 0x7000: 'STRB',
              0x7800: 'LDRB', 0x8000: 'STRH', 0x8800: 'LDRH'}[w & 0xF800]
        return '%s %s,[%s,#0x%X]' % (op, r(w & 7), r((w >> 3) & 7), (w >> 6) & 0x1F)
    if (w & 0xF000) in (0x9000, 0x9800):
        return '%s %s,[sp,#0x%X]' % ('STR' if (w & 0xF000) == 0x9000 else 'LDR',
                                     r((w >> 8) & 7), (w & 0xFF) * 4)
    if (w & 0xF000) == 0xA000:
        if w & 0x0800:
            return 'ADD %s,sp,#0x%X' % (r((w >> 8) & 7), (w & 0xFF) * 4)
        return 'ADR %s,0x%X' % (r((w >> 8) & 7), ((a + 4) & ~3) + (w & 0xFF) * 4)
    if (w & 0xFF00) == 0xB000:
        return '%s sp,#0x%X' % ('SUB' if w & 0x80 else 'ADD', (w & 0x7F) * 4)
    if (w & 0xFE00) == 0xB400:
        ls = [r(i) for i in range(8) if w & (1 << i)]
        if w & 0x100:
            ls.append('lr')
        return 'PUSH {%s}' % ','.join(ls)
    if (w & 0xFE00) == 0xBC00:
        ls = [r(i) for i in range(8) if w & (1 << i)]
        if w & 0x100:
            ls.append('pc')
        return 'POP {%s}' % ','.join(ls)
    if (w & 0xFF00) == 0xB200:
        op = {0xB200: 'SXTH', 0xB240: 'SXTB', 0xB280: 'UXTH', 0xB2C0: 'UXTB',
              0xBA00: 'REV', 0xBA40: 'REV16', 0xBAC0: 'REVSH'}.get(w & 0xFFC0)
        return '%s %s,%s' % (op, r(w & 7), r((w >> 3) & 7)) if op else ''
    if (w & 0xF500) == 0xB100:
        i = (w >> 3) & 0x1F
        off = (i | (0x20 if w & 0x20 else 0))
        off = off - 0x40 if w & 0x20 else off
        return '%s %s,0x%X' % ('CBNZ' if w & 0x800 else 'CBZ', r(w & 7), (a + 4 + off * 2) & 0xFFFFFFFF)
    if (w & 0xFF00) == 0xBE00:
        return 'BKPT #0x%02X' % (w & 0xFF)
    if (w & 0xFF00) == 0xBF00:
        return 'NOP/IT'
    if (w & 0xF000) in (0xC000, 0xC800):
        return '%s %s!,{%s}' % ('STMIA' if (w & 0xF000) == 0xC000 else 'LDMIA',
                                r((w >> 8) & 7), ','.join(r(i) for i in range(8) if w & (1 << i)))
    if (w & 0xF000) == 0xD000:
        cond = ['EQ', 'NE', 'CS', 'CC', 'MI', 'PL', 'VS', 'VC', 'HI', 'LS', 'GE', 'LT', 'GT', 'LE', 'AL', 'XX'][(w >> 8) & 0xF]
        imm = w & 0xFF
        if imm > 0x7F:
            imm -= 0x100
        return 'B%s 0x%X' % (cond, (a + 4 + imm * 2) & 0xFFFFFFFF)
    if (w & 0xFF00) == 0xDF00:
        return 'SVC #0x%02X' % (w & 0xFF)
    if (w & 0xF800) == 0xE000:
        imm = w & 0x7FF
        if imm > 0x3FF:
            imm -= 0x800
        return 'B 0x%X' % ((a + 4 + imm * 2) & 0xFFFFFFFF)
    if (w & 0xF800) == 0xF000:
        t = decode_bl(img, a)
        return 'BL 0x%X' % t if t is not None else 'BL?'
    return 'UNDEF 0x%04X' % w


def dump(img, lo, hi):
    a = lo
    while a < hi:
        w = u16(img, a)
        if (w & 0xF800) == 0xF000 and decode_bl(img, a) is not None:
            print('0x%04X: %02X %02X %02X %02X   %-22s' % (a, img[a], img[a + 1], img[a + 2], img[a + 3],
                                                          annotate(img, a)))
            a += 4
        else:
            print('0x%04X: %02X %02X         %-22s' % (a, img[a], img[a + 1], annotate(img, a)))
            a += 2


def main():
    img = open(BIN, 'rb').read()
    if len(sys.argv) >= 3 and sys.argv[1] == 'clusters':
        vals = {int(x, 0) for x in sys.argv[2].split(',')}
        hits = [(a, rn, im) for a, rn, im in scan_cmp_imm(img) if im in vals]
        best = []
        for reg in range(8):
            g = [(a, imm) for a, rn, imm in hits if rn == reg]
            for i in range(len(g)):
                win = [(a, im) for a, im in g[i:] if a - g[i][0] <= 96]
                kinds = {im for _, im in win}
                if len(kinds) >= 3:
                    best.append((len(kinds), reg, g[i][0], win))
        best.sort(reverse=True)
        seen = set()
        print('同寄存器多样立即数簇 (窗口 96B, 覆盖 >=3 种):')
        for n, reg, start, win in best[:12]:
            key = (reg, start)
            if key in seen:
                continue
            seen.add(key)
            print('  r%d @0x%04X..0x%04X  %d 种: %s' % (
                reg, start, win[-1][0], n,
                ' '.join('%02X@0x%X' % (im, a) for a, im in win)))
        return 0
    if len(sys.argv) >= 3 and sys.argv[1] == 'xref':
        val = int(sys.argv[2], 0)
        print('literal-ref sites for 0x%08X:' % val)
        for a, p in find_literal_refs(img, val):
            ctx = ' | '.join(annotate(img, x) for x in range(max(0, a - 6), a + 8, 2))
            print('  @0x%X  ...%s' % (a, ctx))
        calls = scan_calls(img)
        print('BL callers of 0x%X: %s' % (val, ', '.join('0x%X' % c for c in calls.get(val, [])) or 'none'))
        return 0
    if len(sys.argv) >= 4 and sys.argv[1] == 'dump':
        dump(img, int(sys.argv[2], 0), int(sys.argv[3], 0))
        return 0
    imm_hits = scan_cmp_imm(img)
    reg_hits = scan_cmp_reg(img)
    jt = scan_jump_table_bootstrap(img)

    print('sha256 = ' + hashlib.sha256(img).hexdigest())
    print('CMP #imm8 总数 = %d ; CMP Rn,Rm = %d ; TBB/TBH 引导候选 = %d'
          % (len(imm_hits), len(reg_hits), len(jt)))
    print('\n单个命令码的 CMP 命中 (每种最多列 12 处):')
    for cmd, desc in sorted(CMDS.items()):
        got = [(a, rn) for a, rn, imm in imm_hits if imm == cmd]
        print('  %02X %-22s n=%-3d %s' % (cmd, desc, len(got),
              ', '.join('0x%X(r%d)' % (a, rn) for a, rn in got[:12])))

    groups = cluster(imm_hits)
    cands = [g for g in groups if len({i for _, i in g[2]}) >= MIN_KINDS]
    print('\n候选分发链窗口 (窗口内不同命令码 >= %d):' % MIN_KINDS)
    for lo, hi, items in cands:
        kinds = sorted({i for _, i in items})
        print('  0x%04X..0x%04X  种类=%2d  %s' % (lo, hi, len(kinds),
              ' '.join('%02X@0x%X' % (i, a) for a, i in items)))

    # --- 调用关系: 谁调用了候选分发器 ---
    calls = scan_calls(img)
    print('\n候选分发器 (0x513E) 的调用点:')
    for c in calls.get(0x513E, []):
        print('  BL @0x%04X' % c)
    print('候选分发器同族函数 (0x513E 前后 0x40 内) 的调用点:')
    for t in sorted(calls):
        if 0x50E0 <= t < 0x5260:
            print('  0x%04X <- %s' % (t, ', '.join('0x%X' % x for x in calls[t])))

    # --- 分发表自校 ---
    rows, bad = verify_dispatch(img)
    print('\n手工解出的分发表自校 (%d 条):' % len(rows))
    for r in rows:
        print('  %s  CMP@%s=%s  handler=%s  %s'
              % (r['cmd'], r['cmpAddr'], r['cmpWord'], r['handlerAddr'],
                 'OK' if r['verified'] else 'MISMATCH'))
    print('自校结果: ' + ('全部一致' if not bad else '%d 条不一致' % bad))
    print('\nhandler 固定目标常量: ' + ', '.join(
        '%02X->0x%X' % (c, a) for c, a in sorted(HANDLER_TARGET.items())))

    # --- handler 内的 BL 目标 (F0/AB 等) ---
    print('\nhandler 区 (0x513E..0x5228) 内的 BL:')
    for t in sorted(calls):
        for c in calls[t]:
            if 0x513E <= c < 0x5228:
                print('  0x%X -> 0x%X' % (c, t))

    # --- 报文缓冲 (0x200002AC 及其 +1) 的引用点 ---
    print('\n引用报文缓冲 0x200002AC 的 LDR 指令:')
    for a, p in find_literal_refs(img, 0x200002AC):
        print('  @0x%X  (pool 0x%X)' % (a, p))
    print('\n引用 0x200002AD (命令字) 的 LDR 指令:')
    for a, p in find_literal_refs(img, 0x200002AD):
        print('  @0x%X  (pool 0x%X)' % (a, p))

    # --- 状态机 0x547C 的调用点 ---
    print('\n会话状态机 0x547C 调用点: ' + ', '.join('0x%X' % c for c in calls.get(0x547C, [])))

    payload = {
        'firmwareSha256': hashlib.sha256(img).hexdigest(),
        'scan': {
            'codeRange': ['0x%04X' % CODE_LO, '0x%04X' % CODE_HI],
            'window': WINDOW,
            'minKinds': MIN_KINDS,
            'cmpImmTotal': len(imm_hits),
            'cmpRegTotal': len(reg_hits),
            'jumpTableBootstrap': ['0x%X' % a for a in jt],
            'perCommand': {('%02X' % c): {
                'desc': d,
                'cmpImmHits': [[hex(a), rn] for a, rn, imm in imm_hits if imm == c],
            } for c, d in CMDS.items()},
            'candidateWindows': [{
                'start': '0x%04X' % lo, 'end': '0x%04X' % hi,
                'hits': [{'addr': hex(a), 'cmd': '%02X' % i} for a, i in items],
            } for lo, hi, items in cands],
            'callGraph': {
                'dispatcher': '0x513E',
                'callers': ['0x%X' % c for c in calls.get(0x513E, [])],
                'receiver': '0x5228',
                'receiverCallers': ['0x%X' % c for c in calls.get(0x5228, [])],
            },
        },
        'findings': {
            'receiver': {
                'func': '0x5228',
                'reportBuf': '0x200002AC',
                'channelByte': 'report[0] == 0x04 (CMP r6,#4 @0x526E)',
                'cmdByte': 'report[1] = [0x200002AD] -> r5',
                'lenField': '16-bit @0x200002B4 (= report[8..9]) -> r4',
                'pendingFlag': '0x20000130 bit0',
                'errorPath': '0x52D4 写入 0xFF 到 [x+0x17]',
                'confidence': '代码实证',
            },
            'dispatcher': {
                'func': '0x513E',
                'shape': '编译器生成的二分查找 switch (BGT/DC + BEQ/D0 树)',
                'acceptedCommands': ['%02X' % c for c, _, _ in DISPATCH],
                'default': '0x5224 MOVS r0,#0 (拒绝)',
                'table': rows,
                'confidence': '代码实证',
            },
            'secondPhase': {
                'switchAddr': '0x530E',
                'switchRegister': 'r5 (同一命令字)',
                'note': '待第一相位 pending 位为 0 时进入, 逐命令处理数据块阶段',
                'confidence': '代码实证(结构) / 静态推断(语义)',
            },
            'supportsHostOffsetRead': False,
            'readback': {
                'verdict': True,
                'how': ('第二相位 (0x530E) 为每个段提供成对命令: 偶数/奇数中的读命令把'
                        '固定 flash 基址 + 主机块数交给 0x5104, 由 0x5068 把该段内容拷进应答缓冲 0x200002AC'),
                'readCommands': {('0x%02X' % c): {
                    'flashBase': '0x%X' % b, 'lenExpr': ln, 'mode': m,
                } for c, _, b, ln, m, _ in SECOND_PHASE if m == 1},
                'writeCommands': {('0x%02X' % c): {
                    'flashBase': '0x%X' % b, 'lenExpr': ln, 'mode': m,
                } for c, _, b, ln, m, _ in SECOND_PHASE if m == 2},
                'limits': {('0x%02X' % c): '0x%X' % lim for c, lim, _, _, _, _ in SECOND_PHASE},
                'hostOffsetControl': 'none (基址固定, 主机只能给块数)',
                'confidence': '代码实证 (结构) / 静态推断 (长度单位与模式语义)',
                'note': '此前"无回读"结论被推翻: 旧结论只看第一相位写路径, 漏了第二相位的成对读命令',
            },
            'macroCapacitySignal': {
                'flashBase': '0x97C0',
                'readLimitBlocks': '0x30', 'writeLimitBlocks': '0x31',
                'note': '宏区上限远高于当前工具自限的 17 块, 待实机复验后再放开',
                'confidence': '代码实证 (常量) / 静态推断 (单位)',
            },
            'phaseEvidence': PHASE_EVIDENCE,
            'stateMachine': {
                'func': '0x547C',
                'switchOn': 'state byte [0x200001E8]',
                'table': '0x5488 bytes 05 04 07 0A 0D 10 13 00 -> 8 cases',
                'cases': {
                    '0': '0x5228  命令接收 (report[0]==4 -> 分发器 0x513E)',
                    '1': '0x5068  读: flash -> 应答缓冲 0x200002AC',
                    '2': '0x4F92  写: 只有 BL 0x5956 (program words)',
                    '3': '0x4EB0  构造 04 02 状态应答',
                    '4': '0x4E84  清 pending 位并记录结果',
                },
                'confidence': '代码实证',
            },
            'eraseCallers': {
                'eraseFunc': '0x58B0 (cmd 2 + addr + trigger, poll busy)',
                'directBlCallers': [],
                'literalPointers': [],
                'writePath': '0x4F92 -> 0x5956 only (program), 无擦除调用',
                'verdict': '应用代码中未找到擦除调用: 要么控制器 program 前隐式擦页(硬件行为), 要么擦除发生在未定位路径',
                'confidence': '代码实证(未找到) / 静态推断(隐式擦页可能性)',
            },
            'flashPrimitives': {
                'controller': '0x40062000',
                'regs': {
                    '+0x04': 'status: bit0=busy, bit2=fail',
                    '+0x08': 'command: 1=program word, 2=erase; bit6(0x40)=trigger',
                    '+0x0C': 'data word',
                    '+0x10': 'target address',
                },
                'programByte': '0x58D4(addr, byteLen, src) -> 0 = ok; copies 4B at a time',
                'programWord': '0x5956(addr, wordCount, src) -> same, counted in words',
                'wrapper': '0x1D16(addr, src, len): copy to RAM staging 0x20000C7A -> 0x58D4; result 1 => infinite loop (halt)',
                'erase': 'inside 0x58B0 block: command 2 + address; caller not yet located',
                'confidence': '代码实证',
            },
            'f0Semantics': {
                'target': 'flash 0x6200, 8 bytes',
                'payload': '{0xA5, 7 status bytes read from RAM}',
                'imageDefaultAt0x6200': 'A5 00 01 04 04 01 00 FF ...',
                'verdict': '04 f0 写的是 flash 0x6200 上的 8 字节状态记录, 不是键位段也不直接是宏段',
                'confidence': '代码实证 (目标与内容) / 静态推断 (是否影响持久化)',
            },
            'matrixBuffers': {
                'addr': ['0x2000078E', '0x2000088A', '0x20000986'],
                'entries': 0x7E,
                'note': '三块 126 x u16 缓冲, 间距 0xFC; 疑似扫描矩阵/报告状态, 与 144 格寻址空间不同',
                'confidence': '静态推断',
            },
            'cmd05': '0x5198 仅 MOVS r0,#1 后返回, 无任何副作用 => 04 05 是空操作 (代码实证)',
        },
    }
    with open(OUT, 'w', encoding='utf-8') as f:
        json.dump(payload, f, ensure_ascii=False, indent=1)
    print('\n已写出 ' + os.path.relpath(OUT, ROOT))
    return 0


if __name__ == '__main__':
    sys.exit(main())
