'use strict';

const fs = require('node:fs');
const path = require('node:path');

const MAPPINGS_DIRECTORY = path.resolve(__dirname, '..', '..', 'mappings');

function loadMappings(directory = MAPPINGS_DIRECTORY) {
  const files = fs.readdirSync(directory)
    .filter(file => file.endsWith('.json') && file !== 'register-blocks.json')
    .sort();

  return Object.freeze(files.flatMap(file => {
    const mappings = JSON.parse(fs.readFileSync(path.join(directory, file), 'utf8'));
    if (!Array.isArray(mappings)) throw new TypeError(`${file} must contain an array`);
    return mappings.map(mapping => Object.freeze({ ...mapping, source: file }));
  }));
}

module.exports = { MAPPINGS_DIRECTORY, loadMappings };
