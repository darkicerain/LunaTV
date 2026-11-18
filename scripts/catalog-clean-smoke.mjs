// 清除冒烟测试写入的目录数据（一次性工具）
import { DatabaseSync } from 'node:sqlite';

const path = process.argv[2] || 'data/catalog.db';
const db = new DatabaseSync(path);
db.exec('PRAGMA foreign_keys = ON');
const titles = ['冒烟测试作品', 'P3测试影片', 'P4审核作品', 'P6双写冒烟片'];
for (const t of titles) {
  const rows = db
    .prepare('SELECT cluster_id FROM catalog_profiles WHERE canonical_title LIKE ?')
    .all(`%${t}%`);
  for (const r of rows) {
    const id = r.cluster_id;
    db.prepare('DELETE FROM catalog_members WHERE cluster_id = ?').run(id);
    db.prepare('DELETE FROM catalog_external_ids WHERE cluster_id = ?').run(id);
    db.prepare('DELETE FROM catalog_aliases WHERE cluster_id = ?').run(id);
    db.prepare('DELETE FROM catalog_title_index WHERE cluster_id = ?').run(id);
    db.prepare('DELETE FROM catalog_review_queue WHERE left_cluster = ? OR right_cluster = ?').run(id, id);
    db.prepare('DELETE FROM catalog_record_map WHERE cluster_id = ?').run(id);
    db.prepare('DELETE FROM user_media_records WHERE cluster_id = ?').run(id);
    db.prepare('DELETE FROM catalog_profiles WHERE cluster_id = ?').run(id);
    console.log('cleaned', id);
  }
}
db.close();
console.log('done');
