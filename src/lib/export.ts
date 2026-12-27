import * as XLSX from 'xlsx';
import { jsPDF } from 'jspdf';
import {
  TIEBREAK_LABELS,
  type StandingRow,
  type TiebreakCriterion,
  type TournamentDTO,
} from '../shared/types.ts';

export interface ParsedExcelPlayer {
  code: string;
  fullName: string;
  email: string;
  studentId: string;
  faculty: string;
  major: string;
  elo: number | null;
}

export interface ExcelColumnMapping {
  code: string;
  fullName: string;
  email: string;
  studentId: string;
  faculty: string;
  major: string;
  elo: string;
}

export interface RawExcelSheet {
  headers: string[];
  rows: Record<string, string>[];
  sheetName: string;
}

export interface MappedExcelRowPreview {
  rowIndex: number;
  data: ParsedExcelPlayer;
  errors: string[];
  isValid: boolean;
}

function normalizeHeader(h: string): string {
  return h
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/[^a-z0-9]/g, '');
}

export function autoDetectColumnMapping(headers: string[]): ExcelColumnMapping {
  const find = (patterns: string[], exclude: string[] = []): string => {
    // Exact normalized match first
    for (const h of headers) {
      const n = normalizeHeader(h);
      if (exclude.some((ex) => n.includes(ex))) continue;
      if (patterns.some((p) => n === p)) return h;
    }
    // Partial substring match (handles long Google Form questions like "Họ và tên của bạn là gì?")
    for (const h of headers) {
      const n = normalizeHeader(h);
      if (exclude.some((ex) => n.includes(ex))) continue;
      if (patterns.some((p) => n.includes(p))) return h;
    }
    return '';
  };

  const code = find(['makythu', 'makt', 'playercode', 'code'], ['mssv', 'sinhvien', 'timestamp', 'dau thoigian']);
  const email = find(['diachiemail', 'emailaddress', 'email', 'gmail', 'mail', 'thudientu']);
  const studentId = find(['mssv', 'masosinhvien', 'masinhvien', 'studentid', 'masv']);
  const fullName = find(['hovaten', 'hoten', 'tenkythu', 'tennguoichoi', 'fullname', 'hotendaydu', 'name'], ['khoa', 'nganh', 'truong', 'clb']);
  const major = find(['chuyennganh', 'nganhhoc', 'nganh', 'major'], ['khoanganh']);
  const faculty = find(['khoanganh', 'khoahoc', 'khoa', 'faculty', 'department'], ['dauthoigian', 'thoigian']);
  const elo = find(['hesoelo', 'diemelo', 'elo', 'rating', 'chesscom', 'lichess']);

  return {
    code,
    fullName,
    email,
    studentId,
    faculty: faculty || '',
    major: major || (faculty && normalizeHeader(faculty).includes('khoanganh') ? faculty : ''),
    elo,
  };
}

export async function readExcelForMapping(file: File): Promise<RawExcelSheet> {
  const buf = await file.arrayBuffer();
  const wb = XLSX.read(buf, { type: 'array' });
  const sheetName = wb.SheetNames[0];
  if (!sheetName) {
    throw new Error('File Excel không có trang tính nào.');
  }
  const sheet = wb.Sheets[sheetName];
  const matrix = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: '' });

  if (matrix.length < 2) {
    throw new Error('File Excel cần có ít nhất 1 dòng tiêu đề và 1 dòng dữ liệu.');
  }

  const rawHeaders = (matrix[0] ?? []).map((cell, idx) => {
    const label = String(cell ?? '').trim();
    return label || `Cột ${idx + 1}`;
  });

  // Deduplicate identical header names safely
  const headerCounts = new Map<string, number>();
  const headers = rawHeaders.map((h) => {
    const count = headerCounts.get(h) ?? 0;
    headerCounts.set(h, count + 1);
    return count === 0 ? h : `${h} (${count + 1})`;
  });

  const rows: Record<string, string>[] = [];
  for (let r = 1; r < matrix.length; r++) {
    const cells = matrix[r] ?? [];
    const hasContent = cells.some((c) => String(c ?? '').trim() !== '');
    if (!hasContent) continue;
    const obj: Record<string, string> = {};
    headers.forEach((h, cIdx) => {
      obj[h] = String(cells[cIdx] ?? '').trim();
    });
    rows.push(obj);
  }

  if (rows.length === 0) {
    throw new Error('Trang tính không có dòng dữ liệu kỳ thủ nào.');
  }

  return { headers, rows, sheetName };
}

const SIMPLE_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function mapExcelRowsWithMapping(
  rows: Record<string, string>[],
  mapping: ExcelColumnMapping,
): MappedExcelRowPreview[] {
  return rows.map((row, idx) => {
    const code = mapping.code ? (row[mapping.code] ?? '').trim() : '';
    const fullName = mapping.fullName ? (row[mapping.fullName] ?? '').trim() : '';
    const email = mapping.email ? (row[mapping.email] ?? '').trim() : '';
    const studentId = mapping.studentId ? (row[mapping.studentId] ?? '').trim() : '';
    const faculty = mapping.faculty ? (row[mapping.faculty] ?? '').trim() : '';
    const major = mapping.major ? (row[mapping.major] ?? '').trim() : '';
    const eloRaw = mapping.elo ? (row[mapping.elo] ?? '').trim() : '';
    // Extract first numeric value in case Google Form response is like "1450 (chess.com)"
    const eloMatch = eloRaw.match(/\d{3,4}/);
    const eloNum = eloMatch ? Number(eloMatch[0]) : eloRaw !== '' ? Number(eloRaw) : NaN;
    const elo = Number.isFinite(eloNum) && eloNum >= 0 && eloNum <= 4000 ? Math.round(eloNum) : null;

    const errors: string[] = [];
    if (!fullName || fullName.length < 2) errors.push('Thiếu Họ tên');
    if (!email || !SIMPLE_EMAIL_RE.test(email)) errors.push('Email/Gmail không hợp lệ');
    if (!studentId) errors.push('Thiếu MSSV');
    if (!faculty) errors.push('Thiếu Khoa');
    if (!major) errors.push('Thiếu Ngành');

    return {
      rowIndex: idx + 2,
      data: { code, fullName, email, studentId, faculty, major, elo },
      errors,
      isValid: errors.length === 0,
    };
  });
}

export function downloadPlayersTemplateExcel(): void {
  const sample = [
    {
      'Mã kỳ thủ (để trống tự tạo)': '',
      'Họ và tên *': 'Nguyễn Minh Khôi',
      'Gmail / Email *': 'khoinm@gmail.com',
      'MSSV *': '2256010012',
      'Khoa *': 'Quan hệ Quốc tế',
      'Ngành *': 'Quan hệ Quốc tế',
      'Elo (không bắt buộc)': 1650,
    },
    {
      'Mã kỳ thủ (để trống tự tạo)': '',
      'Họ và tên *': 'Trần Ngọc Lan Anh',
      'Gmail / Email *': 'anhtnl@hcmussh.edu.vn',
      'MSSV *': '2356020045',
      'Khoa *': 'Báo chí & Truyền thông',
      'Ngành *': 'Truyền thông Đa phương tiện',
      'Elo (không bắt buộc)': 1480,
    },
  ];
  const ws = XLSX.utils.json_to_sheet(sample);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'MauKyThu_GGForm');
  XLSX.writeFile(wb, 'USSH_Chess_Mau_Danh_Sach_Ky_Thu.xlsx');
}

export function exportStandingsExcel(
  tournament: TournamentDTO,
  standings: StandingRow[],
  roundNumber: number,
): void {
  const tiebreaks: TiebreakCriterion[] = tournament.tiebreakOrder;
  const rows = standings.map((s) => {
    const base: Record<string, string | number> = {
      Hạng: s.rank,
      'Mã kỳ thủ': s.code,
      'Họ và tên': s.fullName + (s.withdrawn ? ' (Rút lui)' : ''),
      Elo: s.elo ?? '',
      Điểm: s.score,
      Thắng: s.wins,
      Hòa: s.draws,
      Thua: s.losses,
    };
    tiebreaks.forEach((tb) => {
      base[TIEBREAK_LABELS[tb]] = s.tiebreakValues[tb] ?? 0;
    });
    base['Cầm Trắng'] = s.whiteCount;
    base['Cầm Đen'] = s.blackCount;
    return base;
  });

  const ws = XLSX.utils.json_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  const sheetTitle = roundNumber > 0 ? `Vong_${roundNumber}` : 'DanhSach';
  XLSX.utils.book_append_sheet(wb, ws, sheetTitle);

  const safeName = tournament.name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 40);

  XLSX.writeFile(wb, `BXH_${safeName}_Vong${roundNumber}.xlsx`);
}

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function fmtScore(val: number): string {
  return Number.isInteger(val) ? String(val) : val.toFixed(1).replace('.', ',');
}

/**
 * Generates a crisp Unicode Vietnamese PDF by drawing high-DPI pages onto HTML5 canvas
 * and embedding into jsPDF. Eliminates Helvetica glyph corruption for Vietnamese diacritics.
 */
export async function exportStandingsPdf(
  tournament: TournamentDTO,
  standings: StandingRow[],
  roundNumber: number,
): Promise<void> {
  await document.fonts.ready;

  // Landscape A4 in points (approx 842 x 595), draw at 2x DPI (1684 x 1190)
  const scale = 2;
  const pageW = 842 * scale;
  const pageH = 595 * scale;
  const marginX = 36 * scale;
  const headerH = 92 * scale;
  const tableHeaderH = 28 * scale;
  const rowH = 24 * scale;
  const footerH = 30 * scale;
  const maxRowsPerPage = Math.max(
    1,
    Math.floor((pageH - headerH - tableHeaderH - footerH - 24 * scale) / rowH),
  );

  const logoImg = await loadImage(`${import.meta.env.BASE_URL}assets/aistudio/image_7b7d19f3.png`);
  const tiebreaks = tournament.tiebreakOrder.slice(0, 3); // top 3 for clean PDF width

  const pdf = new jsPDF({
    orientation: 'landscape',
    unit: 'pt',
    format: 'a4',
  });

  const totalPages = Math.max(1, Math.ceil(standings.length / maxRowsPerPage));

  const cols: Array<{ label: string; width: number; align: 'left' | 'right' | 'center' }> = [
    { label: 'Hạng', width: 42 * scale, align: 'center' },
    { label: 'Mã KT', width: 72 * scale, align: 'left' },
    { label: 'Họ và tên', width: 196 * scale, align: 'left' },
    { label: 'Điểm', width: 52 * scale, align: 'right' },
    { label: 'T', width: 32 * scale, align: 'center' },
    { label: 'H', width: 32 * scale, align: 'center' },
    { label: 'B', width: 32 * scale, align: 'center' },
  ];

  const tbWidth = Math.floor((226 * scale) / Math.max(1, tiebreaks.length));
  tiebreaks.forEach((tb) => {
    const shortLabel =
      tb === 'buchholz_cut1'
        ? 'BH-Cut1'
        : tb === 'buchholz'
          ? 'Buchholz'
          : tb === 'sonneborn_berger'
            ? 'SB'
            : tb === 'direct_encounter'
              ? 'Đối kháng'
              : 'Số thắng';
    cols.push({ label: shortLabel, width: tbWidth, align: 'right' });
  });

  cols.push({ label: 'Trắng', width: 43 * scale, align: 'center' });
  cols.push({ label: 'Đen', width: 43 * scale, align: 'center' });

  for (let p = 0; p < totalPages; p++) {
    if (p > 0) pdf.addPage('a4', 'landscape');
    const canvas = document.createElement('canvas');
    canvas.width = pageW;
    canvas.height = pageH;
    const ctx = canvas.getContext('2d');
    if (!ctx) continue;

    // White background
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, pageW, pageH);

    // Top navy banner
    ctx.fillStyle = '#001427';
    ctx.fillRect(0, 0, pageW, headerH - 10 * scale);
    // Champagne gold accent line
    ctx.fillStyle = '#D1AA52';
    ctx.fillRect(0, headerH - 10 * scale, pageW, 3 * scale);

    if (logoImg) {
      ctx.drawImage(logoImg, marginX, 11 * scale, 60 * scale, 60 * scale);
    }

    const titleX = logoImg ? marginX + 74 * scale : marginX;
    ctx.fillStyle = '#E5C678';
    ctx.font = `600 ${11 * scale}px "Be Vietnam Pro", sans-serif`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText('USSH CHESS CLUB · BẢNG XẾP HẠNG CHÍNH THỨC', titleX, 18 * scale);

    ctx.fillStyle = '#FFFFFF';
    ctx.font = `700 ${19 * scale}px "Be Vietnam Pro", sans-serif`;
    ctx.fillText(tournament.name, titleX, 34 * scale);

    ctx.fillStyle = '#CBD5E1';
    ctx.font = `400 ${10 * scale}px "Be Vietnam Pro", sans-serif`;
    const formatText =
      tournament.format === 'swiss_dutch' ? 'Hệ Thụy Sĩ (Dutch System)' : 'Hệ Thụy Sĩ (Tiêu chuẩn)';
    ctx.fillText(
      `Ngày: ${tournament.date}  ·  ${formatText}  ·  Sau vòng ${roundNumber}/${tournament.totalRounds}`,
      titleX,
      60 * scale,
    );

    // Table header
    const tableTop = headerH + 6 * scale;
    const tableW = cols.reduce((acc, c) => acc + c.width, 0);
    ctx.fillStyle = '#0F2947';
    ctx.fillRect(marginX, tableTop, tableW, tableHeaderH);

    ctx.fillStyle = '#FFFFFF';
    ctx.font = `600 ${9.5 * scale}px "Be Vietnam Pro", sans-serif`;
    ctx.textBaseline = 'middle';

    let x = marginX;
    cols.forEach((col) => {
      const pad = 8 * scale;
      ctx.textAlign = col.align;
      const textX =
        col.align === 'center' ? x + col.width / 2 : col.align === 'right' ? x + col.width - pad : x + pad;
      ctx.fillText(col.label, textX, tableTop + tableHeaderH / 2);
      x += col.width;
    });

    // Rows
    const slice = standings.slice(p * maxRowsPerPage, (p + 1) * maxRowsPerPage);
    slice.forEach((s, idx) => {
      const y = tableTop + tableHeaderH + idx * rowH;
      if (idx % 2 === 1) {
        ctx.fillStyle = '#F6F8FB';
        ctx.fillRect(marginX, y, tableW, rowH);
      }

      ctx.strokeStyle = '#E2E8F0';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(marginX, y + rowH);
      ctx.lineTo(marginX + tableW, y + rowH);
      ctx.stroke();

      const values: string[] = [
        String(s.rank),
        s.code,
        s.fullName + (s.withdrawn ? ' (Rút lui)' : ''),
        fmtScore(s.score),
        String(s.wins),
        String(s.draws),
        String(s.losses),
        ...tiebreaks.map((tb) => fmtScore(s.tiebreakValues[tb] ?? 0)),
        String(s.whiteCount),
        String(s.blackCount),
      ];

      x = marginX;
      cols.forEach((col, cIdx) => {
        const pad = 8 * scale;
        ctx.textAlign = col.align;
        const textX =
          col.align === 'center'
            ? x + col.width / 2
            : col.align === 'right'
              ? x + col.width - pad
              : x + pad;
        ctx.fillStyle = cIdx === 0 && s.rank <= 3 ? '#8F6B22' : cIdx === 3 ? '#001427' : '#1E293B';
        ctx.font =
          cIdx === 0 || cIdx === 3
            ? `700 ${9.5 * scale}px "Be Vietnam Pro", sans-serif`
            : `400 ${9.5 * scale}px "Be Vietnam Pro", sans-serif`;
        const text = values[cIdx] ?? '';
        ctx.fillText(text, textX, y + rowH / 2, col.width - pad * 1.5);
        x += col.width;
      });
    });

    // Footer
    ctx.fillStyle = '#64748B';
    ctx.font = `400 ${8.5 * scale}px "Be Vietnam Pro", sans-serif`;
    ctx.textAlign = 'left';
    ctx.fillText(
      `Hệ số phụ ưu tiên: ${tournament.tiebreakOrder.map((t) => TIEBREAK_LABELS[t]).join(' → ')}`,
      marginX,
      pageH - 16 * scale,
    );
    ctx.textAlign = 'right';
    ctx.fillText(`Trang ${p + 1} / ${totalPages}`, marginX + tableW, pageH - 16 * scale);

    pdf.addImage(canvas.toDataURL('image/png'), 'PNG', 0, 0, 842, 595);
  }

  const safeName = tournament.name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_|_$/g, '')
    .slice(0, 40);

  pdf.save(`BXH_${safeName}_Vong${roundNumber}.pdf`);
}
