'use strict';

const READ_BLOCKS = Object.freeze([
  { start: 201, count: 34, name: 'SMG-II telemetry' },
  { start: 171, count: 14, name: 'Device identification' },
  { start: 80, count: 12, name: 'Alternative AC telemetry' },
  { start: 345, count: 5, name: 'Alternative battery telemetry' },
  { start: 643, count: 1, name: 'Rated power candidate' }
]);

module.exports = { READ_BLOCKS };
