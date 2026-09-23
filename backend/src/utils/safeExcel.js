const path = require('path');
const fs = require('fs');
const ExcelJS = require('exceljs');

const dangerousKeys = new Set(['__proto__', 'prototype', 'constructor']);

function normalizeCellValue(value) {
  if (value === null || value === undefined) return value;
  if (value instanceof Date) return value;
  if (typeof value !== 'object') return value;

  if (Object.prototype.hasOwnProperty.call(value, 'result')) {
    return normalizeCellValue(value.result);
  }
  if (value.richText) {
    return value.richText.map(part => part.text || '').join('');
  }
  if (value.text) return value.text;
  if (value.hyperlink) return value.text || value.hyperlink;

  return String(value);
}

function rowToArray(row, columnCount) {
  const values = [];
  for (let col = 1; col <= columnCount; col++) {
    values.push(normalizeCellValue(row.getCell(col).value));
  }
  return values;
}

// ==================== 解析前的体积闸门（2026-09-23 v1.101.0） ====================
// 上传只限压缩后 10MB，而 exceljs 的 readFile 会把整本解压进内存。一个高压缩比的 xlsx
// （几 MB 的 zip 里塞几百 MB 的重复单元格）足以把进程顶过 pm2 的 500M 内存墙 → 重启 → 全站中断；
// 渠道外部账号也有上传权限。所以在交给 exceljs 之前，先只读 zip 的中央目录，
// 把各条目「声明的解压后大小」加起来，超限直接拒绝 —— 不解压任何内容。
const MAX_UNCOMPRESSED_BYTES = Number(process.env.EXCEL_MAX_UNCOMPRESSED_BYTES) || 80 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 2000;
const MAX_SHEET_ROWS = Number(process.env.EXCEL_MAX_ROWS) || 50000;

class ExcelLimitError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ExcelLimitError';
    this.userFacing = true;
  }
}

function inspectZipDirectory(buffer) {
  // End of Central Directory：固定 22 字节 + 可变注释（≤65535），从尾部往回找签名
  const EOCD_SIG = 0x06054b50;
  const CEN_SIG = 0x02014b50;
  const minStart = Math.max(0, buffer.length - 22 - 0xffff);
  let eocd = -1;
  for (let i = buffer.length - 22; i >= minStart; i--) {
    if (buffer.readUInt32LE(i) === EOCD_SIG) { eocd = i; break; }
  }
  if (eocd < 0) throw new ExcelLimitError('文件不是有效的 xlsx（找不到 zip 目录），请用 Excel 重新另存为 .xlsx 后再上传');
  const entries = buffer.readUInt16LE(eocd + 10);
  const dirSize = buffer.readUInt32LE(eocd + 12);
  const dirOffset = buffer.readUInt32LE(eocd + 16);
  if (entries === 0xffff || dirOffset === 0xffffffff || dirSize === 0xffffffff) {
    throw new ExcelLimitError('文件结构超出可导入范围（ZIP64），请拆分后再上传');
  }
  if (entries > MAX_ZIP_ENTRIES) throw new ExcelLimitError('文件内部条目过多，请确认上传的是导入模板');
  if (dirOffset + dirSize > buffer.length) throw new ExcelLimitError('文件已损坏（zip 目录越界），请重新导出后上传');

  let total = 0;
  let cursor = dirOffset;
  for (let n = 0; n < entries; n++) {
    if (cursor + 46 > buffer.length || buffer.readUInt32LE(cursor) !== CEN_SIG) {
      throw new ExcelLimitError('文件已损坏（zip 目录不完整），请重新导出后上传');
    }
    const uncompressed = buffer.readUInt32LE(cursor + 24);
    if (uncompressed === 0xffffffff) throw new ExcelLimitError('文件结构超出可导入范围（ZIP64），请拆分后再上传');
    total += uncompressed;
    if (total > MAX_UNCOMPRESSED_BYTES) {
      throw new ExcelLimitError(`文件解压后超过 ${Math.round(MAX_UNCOMPRESSED_BYTES / 1024 / 1024)}MB，请删掉无关的工作表或拆分后再上传`);
    }
    const nameLen = buffer.readUInt16LE(cursor + 28);
    const extraLen = buffer.readUInt16LE(cursor + 30);
    const commentLen = buffer.readUInt16LE(cursor + 32);
    cursor += 46 + nameLen + extraLen + commentLen;
  }
  return { entries, uncompressedBytes: total };
}

function assertSheetRows(worksheet) {
  const rows = Number(worksheet && worksheet.rowCount) || 0;
  if (rows > MAX_SHEET_ROWS) {
    throw new ExcelLimitError(`工作表「${worksheet.name}」有 ${rows} 行，超过单次导入上限 ${MAX_SHEET_ROWS} 行，请拆分后再上传`);
  }
}

async function readWorkbook(filePath) {
  let ext = path.extname(filePath).toLowerCase();
  if (!ext) {
    const header = fs.readFileSync(filePath, { encoding: null, flag: 'r' }).subarray(0, 2).toString('utf8');
    ext = header === 'PK' ? '.xlsx' : '.csv';
  }
  const workbook = new ExcelJS.Workbook();

  if (ext === '.csv') {
    const worksheet = await workbook.csv.readFile(filePath);
    assertSheetRows(worksheet);
    return {
      SheetNames: [worksheet.name],
      Sheets: { [worksheet.name]: worksheet }
    };
  }

  // 先看目录再解压：超限的文件在这里就被拒，exceljs 一个字节都不会展开
  inspectZipDirectory(fs.readFileSync(filePath));

  await workbook.xlsx.readFile(filePath, {
    ignoreNodes: ['dataValidations', 'extLst']
  });

  const sheets = {};
  workbook.worksheets.forEach(worksheet => {
    assertSheetRows(worksheet);
    sheets[worksheet.name] = worksheet;
  });

  return {
    SheetNames: workbook.worksheets.map(worksheet => worksheet.name),
    Sheets: sheets
  };
}

function sheetToJson(worksheet, options = {}) {
  const columnCount = worksheet.columnCount || 0;

  if (options.header === 1) {
    const rows = [];
    worksheet.eachRow({ includeEmpty: false }, row => {
      rows.push(rowToArray(row, columnCount));
    });
    return rows;
  }

  const headerRow = worksheet.getRow(1);
  const headers = rowToArray(headerRow, columnCount).map(header => String(header || '').trim());
  const rows = [];

  for (let rowNumber = 2; rowNumber <= worksheet.rowCount; rowNumber++) {
    const row = worksheet.getRow(rowNumber);
    const record = Object.create(null);
    let hasValue = false;

    for (let col = 1; col <= columnCount; col++) {
      const header = headers[col - 1];
      if (!header || dangerousKeys.has(header)) continue;

      let value = normalizeCellValue(row.getCell(col).value);
      if ((value === null || value === undefined) && Object.prototype.hasOwnProperty.call(options, 'defval')) {
        value = options.defval;
      }
      if (value !== null && value !== undefined && value !== '') hasValue = true;
      record[header] = value;
    }

    if (hasValue || options.blankrows) {
      Object.defineProperty(record, '__rowNum__', { value: rowNumber, enumerable: false });
      rows.push(record);
    }
  }

  return rows;
}

function book_new() {
  return { __sheets: [] };
}

function aoa_to_sheet(rows) {
  return { __rows: rows };
}

function json_to_sheet(data) {
  const headers = [];
  data.forEach(row => {
    Object.keys(row || {}).forEach(key => {
      if (!headers.includes(key)) headers.push(key);
    });
  });
  return { __rows: [headers, ...data.map(row => headers.map(header => row?.[header]))] };
}

function sanitizeCellForWrite(value) {
  if (typeof value !== 'string') return value;
  return /^[=+\-@]/.test(value) ? `'${value}` : value;
}

function book_append_sheet(workbook, sheet, name) {
  workbook.__sheets.push({ name, rows: sheet.__rows || [] });
}

function toExcelWorkbook(workbook) {
  const excelWorkbook = new ExcelJS.Workbook();
  (workbook.__sheets || []).forEach(sheet => {
    const worksheet = excelWorkbook.addWorksheet(sheet.name || 'Sheet1');
    (sheet.rows || []).forEach(row => worksheet.addRow((row || []).map(sanitizeCellForWrite)));
  });
  return excelWorkbook;
}

async function write(workbook) {
  const buffer = await toExcelWorkbook(workbook).xlsx.writeBuffer();
  return Buffer.from(buffer);
}

async function writeFile(workbook, filePath) {
  await toExcelWorkbook(workbook).xlsx.writeFile(filePath);
}

module.exports = {
  readWorkbook,
  inspectZipDirectory,
  ExcelLimitError,
  EXCEL_LIMITS: { MAX_UNCOMPRESSED_BYTES, MAX_ZIP_ENTRIES, MAX_SHEET_ROWS },
  sheetToJson,
  sanitizeCellForWrite,
  xlsx: {
    utils: {
      book_new,
      aoa_to_sheet,
      json_to_sheet,
      book_append_sheet
    },
    write,
    writeFile
  }
};
