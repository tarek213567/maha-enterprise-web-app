import cron, { ScheduledTask } from 'node-cron';
import { BrowserWindow } from 'electron';
import { AppDatabase } from '../db/database';

/** Local-only scheduled SQLite snapshots. */
export class LocalBackupScheduler {
  private readonly db: AppDatabase;
  private readonly getWindow: () => BrowserWindow | null;
  private tasks: ScheduledTask[] = [];
  private running = false;

  constructor(db: AppDatabase, getWindow: () => BrowserWindow | null) {
    this.db = db;
    this.getWindow = getWindow;
  }

  public init() {
    if (this.tasks.length) return;
    for (const slot of ['13:00', '19:00']) {
      const [hour, minute] = slot.split(':');
      const task = cron.schedule(minute + ' ' + hour + ' * * *', () => void this.runScheduledBackup(slot));
      this.tasks.push(task);
    }
  }

  private async runScheduledBackup(slot: string) {
    if (this.running) return;
    this.running = true;
    try {
      const result = this.db.createBackup();
      const win = this.getWindow();
      if (win && !win.isDestroyed()) win.webContents.send('drive:backupResult', { slot, ...result, isCloud: false });
    } catch (error) {
      console.error('[LOCAL-BACKUP] Scheduled backup failed:', error);
    } finally {
      this.running = false;
    }
  }

  public stopAll() {
    this.tasks.forEach((task) => task.stop());
    this.tasks = [];
  }
}
