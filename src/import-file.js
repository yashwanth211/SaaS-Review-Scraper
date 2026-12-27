const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { TextDecoder } = require('node:util');

const requiredHeaders = ['date', 'description'];
const optionalHeaders = ['sourceReviewId', 'title', 'reviewer', 'rating', 'source', 'product'];
const knownHeaders = new Set([...requiredHeaders, ...optionalHeaders]);

function parseCsv(content) {
  const reviews = [];
  let headers;
  let offset = 0;
  let record = 0;

  function fail(message) {
    throw new Error(`CSV record ${record}: ${message}`);
  }

  function readField() {
    if (content[offset] !== '"') {
      const start = offset;
      while (offset < content.length && !',\r\n'.includes(content[offset])) {
        if (content[offset] === '"') fail('Unexpected quote in an unquoted field.');
        offset++;
      }
      return content.slice(start, offset);
    }

    offset++;
    let field = '';
    while (offset < content.length) {
      const quote = content.indexOf('"', offset);
      if (quote === -1) break;
      field += content.slice(offset, quote);
      offset = quote + 1;
      if (content[offset] !== '"') return field;
      field += '"';
      offset++;
    }
    fail('Unclosed quoted field.');
  }

  while (offset < content.length) {
    record++;
    const start = offset;
    const fields = [];
    while (true) {
      fields.push(readField());
      if (content[offset] !== ',') break;
      offset++;
    }

    const blank = start === offset;
    if (content.startsWith('\r\n', offset)) offset += 2;
    else if (content[offset] === '\n') offset++;
    else if (offset < content.length) fail('Expected a comma or line ending after the field.');
    if (blank) continue;

    if (!headers) {
      if (new Set(fields).size !== fields.length) fail('CSV header names must be unique.');
      const unknown = fields.find(field => !knownHeaders.has(field));
      if (unknown !== undefined) fail('Unknown CSV header ' + JSON.stringify(unknown) + '.');
      if (requiredHeaders.some(header => !fields.includes(header))) {
        fail('CSV headers must include date and description.');
      }
      headers = fields;
      continue;
    }

    if (fields.length !== headers.length) fail(`Expected ${headers.length} fields, found ${fields.length}.`);
    reviews.push(Object.fromEntries(headers.map((header, index) => {
      const field = fields[index];
      return [header, optionalHeaders.includes(header) && !field.trim() ? null : field];
    })));
  }

  if (!headers) throw new Error('CSV headers must include date and description.');
  return reviews;
}

function parseJson(content) {
  let reviews;
  try {
    reviews = JSON.parse(content);
  } catch (error) {
    throw new Error('Invalid JSON import file.', { cause: error });
  }
  if (!Array.isArray(reviews)) throw new Error('JSON import file must contain an array of reviews.');
  return reviews;
}

function readImportFile(filename) {
  const extension = path.extname(filename).toLowerCase();
  if (!['.csv', '.json'].includes(extension)) throw new Error('Use a .csv or .json import file.');
  const bytes = fs.readFileSync(filename);
  let content;
  try {
    content = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch (error) {
    throw new Error('Import file must contain valid UTF-8.', { cause: error });
  }
  return {
    reviews: extension === '.csv' ? parseCsv(content) : parseJson(content),
    inputFile: path.basename(filename),
    inputSha256: createHash('sha256').update(bytes).digest('hex')
  };
}

module.exports = { readImportFile };
