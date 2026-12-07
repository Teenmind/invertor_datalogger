'use strict';

const fs = require('node:fs');
const path = require('node:path');

function createJsonlStore(filePath) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });

  return {
    append(value) {
      fs.appendFileSync(filePath, `${JSON.stringify(value)}\n`, 'utf8');
    },
    readAll() {
      if (!fs.existsSync(filePath)) return [];
      return fs.readFileSync(filePath, 'utf8')
        .split(/\r?\n/)
        .filter(Boolean)
        .map(line => JSON.parse(line));
    }
  };
}

module.exports = { createJsonlStore };
