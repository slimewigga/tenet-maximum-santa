const path = require('node:path');
const { SantaStore } = require('./src/store');
const { createApp } = require('./src/app');

const PORT = Number(process.env.PORT) || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');

const store = new SantaStore(DATA_DIR);
const app = createApp(store);

app.listen(PORT, () => {
  console.log(`🎅 TENET × Максимум Secret Santa server running at http://localhost:${PORT}`);
  console.log(`📁 Data directory: ${path.resolve(DATA_DIR)}`);
});
