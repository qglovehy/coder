import {
  DatabaseSync,
  type SQLInputValue,
  type SQLOutputValue,
} from 'node:sqlite'

type SqlRow = Record<string, SQLOutputValue>

/** Parameterized operations shared by local SQLite repositories. */
export class SqliteStore {
  /** Open a private database with an optional trusted extension.
   * @param path Resolved path to the database.
   * @param extension Native extension supplied by the application.
   */
  constructor(path: string, extension?: (database: DatabaseSync) => void) {
    this.database = new DatabaseSync(path, {
      allowExtension: Boolean(extension),
    })

    try {
      extension?.(this.database)

      if (extension) {
        this.database.enableLoadExtension(false)
      }

      this.database.exec('PRAGMA busy_timeout=3000; PRAGMA foreign_keys=ON;')
    } catch (error) {
      this.close()
      throw error
    }
  }

  private readonly database: DatabaseSync

  /** Execute a parameterized insert, update or delete.
   * @param sql Repository-owned SQL.
   * @param values Bound data values in SQL order.
   */
  run(sql: string, ...values: SQLInputValue[]) {
    return this.database.prepare(sql).run(...values)
  }

  /** Query the first matching row.
   * @param sql Repository-owned SQL.
   * @param values Bound data values in SQL order.
   */
  get<T extends SqlRow>(sql: string, ...values: SQLInputValue[]) {
    return this.database.prepare(sql).get(...values) as T | undefined
  }

  /** Query the matching rows.
   * @param sql Repository-owned SQL.
   * @param values Bound data values in SQL order.
   */
  all<T extends SqlRow>(sql: string, ...values: SQLInputValue[]) {
    return this.database.prepare(sql).all(...values) as T[]
  }

  /** Apply ordered, atomic schema migrations.
   * @param migrations Repository-owned SQL indexed by schema version minus one.
   */
  migrate(migrations: readonly string[]) {
    this.transaction(() => {
      const version = Number(this.get('PRAGMA user_version')?.user_version)

      if (version > migrations.length) {
        throw new Error(
          'SQLite schema version is newer than this library supports',
        )
      }

      for (let index = version; index < migrations.length; index++) {
        this.database.exec(migrations[index])

        this.database.exec('PRAGMA user_version=' + (index + 1))
      }
    })
  }

  /** Execute synchronous writes in one transaction.
   * @param write Repository operation to commit together.
   */
  transaction<T>(write: () => T): T {
    this.database.exec('BEGIN IMMEDIATE')

    try {
      const result = write()

      this.database.exec('COMMIT')

      return result
    } catch (error) {
      if (this.database.isTransaction) {
        this.database.exec('ROLLBACK')
      }

      throw error
    }
  }

  /** Release the database file. */
  close() {
    this.database.close()
  }
}
