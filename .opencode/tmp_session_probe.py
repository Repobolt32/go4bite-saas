import sqlite3, os

db = os.path.expandvars(r"%USERPROFILE%\.local\share\opencode\opencode.db")
con = sqlite3.connect(db)
cur = con.cursor()
# session table schema + rows for this directory
cur.execute("SELECT name, sql FROM sqlite_master WHERE type='table' AND name IN ('session','project')")
for name, sql in cur.fetchall():
    print(name, "::", sql)
print("---")
cur.execute("SELECT id, directory, title, time_created, time_updated FROM session ORDER BY time_updated DESC LIMIT 5")
for row in cur.fetchall():
    print(row)
con.close()
