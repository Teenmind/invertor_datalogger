'use strict';

const registerBlocks = require('../../mappings/register-blocks.json');

const READ_BLOCKS = Object.freeze(Object.entries(registerBlocks).map(([name, block]) =>
  Object.freeze({ ...block, name })
));

module.exports = { READ_BLOCKS };
