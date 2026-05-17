// server.js - simple Express + better-sqlite3 backend
const express = require('express');
const bodyParser = require('body-parser');
const path = require('path');
const Database = require('better-sqlite3');
const fs = require('fs');
const app = express();
const PORT = process.env.PORT || 3000;

app.use(bodyParser.json());
app.use(express.static(path.join(__dirname,'public')));
const dbFile = path.join(__dirname,'data','library.db');
if(!fs.existsSync(path.join(__dirname,'data'))){ fs.mkdirSync(path.join(__dirname,'data')); }
const initSQL = `
CREATE TABLE IF NOT EXISTS books(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  author TEXT NOT NULL,
  genre TEXT,
  copies INTEGER DEFAULT 1,
  available INTEGER DEFAULT 1
);
CREATE TABLE IF NOT EXISTS members(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  email TEXT,
  role TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS borrows(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  member_id INTEGER NOT NULL,
  book_id INTEGER NOT NULL,
  borrow_date TEXT,
  due_date TEXT,
  returned INTEGER DEFAULT 0,
  return_date TEXT,
  FOREIGN KEY(member_id) REFERENCES members(id),
  FOREIGN KEY(book_id) REFERENCES books(id)
);
`;

const db = new Database(dbFile);
// apply init SQL
db.exec(initSQL);

// Utility queries
const getBooksStmt = db.prepare('SELECT * FROM books ORDER BY id');
const getMembersStmt = db.prepare('SELECT * FROM members ORDER BY id');

// API: Books
app.get('/api/books', (req,res)=>{
  const q = req.query.q || '';
  if(q){
    const t = `%${q}%`;
    const stmt = db.prepare("SELECT * FROM books WHERE title LIKE ? OR author LIKE ? OR genre LIKE ? ORDER BY id");
    return res.json(stmt.all(t,t,t));
  }
  res.json(getBooksStmt.all());
});

app.post('/api/books', (req,res)=>{
  const {title,author,genre,copies} = req.body;
  if(!title||!author) return res.status(400).json({error:'title and author required'});
  const av = Math.max(0,Number(copies)||1);
  const stmt = db.prepare('INSERT INTO books(title,author,genre,copies,available) VALUES(?,?,?,?,?)');
  const info = stmt.run(title,author,genre,av,av);
  res.json({id:info.lastInsertRowid});
});

app.put('/api/books/:id', (req,res)=>{
  const id = Number(req.params.id);
  const {title,author,genre,copies,available} = req.body;
  const stmt = db.prepare('UPDATE books SET title=?,author=?,genre=?,copies=?,available=? WHERE id=?');
  stmt.run(title,author,genre,Number(copies)||1,Number(available)||0,id);
  res.json({ok:true});
});

app.delete('/api/books/:id',(req,res)=>{
  const id = Number(req.params.id);
  db.prepare('DELETE FROM books WHERE id=?').run(id);
  res.json({ok:true});
});

// API: Members
app.get('/api/members',(req,res)=>{ res.json(getMembersStmt.all()); });
app.post('/api/members',(req,res)=>{
  const {name,email,role} = req.body;
  if(!name) return res.status(400).json({error:'name required'});
  const info = db.prepare('INSERT INTO members(name,email,role) VALUES(?,?,?)').run(name,email,role);
  res.json({id:info.lastInsertRowid});
});
app.put('/api/members/:id',(req,res)=>{
  const id=Number(req.params.id); const {name,email,role}=req.body;
  db.prepare('UPDATE members SET name=?,email=?,role=? WHERE id=?').run(name,email,role,id);
  res.json({ok:true});
});
app.delete('/api/members/:id',(req,res)=>{ db.prepare('DELETE FROM members WHERE id=?').run(Number(req.params.id)); res.json({ok:true}); });

// API: Borrow / Return / Renew / Reports
app.post('/api/borrow',(req,res)=>{
  const {memberId,bookId,days} = req.body;
  const member = db.prepare('SELECT * FROM members WHERE id=?').get(memberId);
  const book = db.prepare('SELECT * FROM books WHERE id=?').get(bookId);
  if(!member||!book) return res.status(400).json({error:'invalid member or book'});
  if(book.available<=0) return res.status(400).json({error:'no copies available'});
  // check max per member (settings - hardcoded for demo)
  const maxPer = Number(process.env.MAX_PER_MEMBER||5);
  const borrowedCount = db.prepare('SELECT COUNT(*) as c FROM borrows WHERE member_id=? AND returned=0').get(memberId).c;
  if(borrowedCount>=maxPer) return res.status(400).json({error:'member reached max books'});
  const borrowDate = new Date();
  const due = new Date();
  due.setDate(due.getDate()+Math.min(Number(days)||14, Number(process.env.MAX_DAYS||30)));
  const dueStr = due.toISOString().split('T')[0];
  db.prepare('INSERT INTO borrows(member_id,book_id,borrow_date,due_date) VALUES(?,?,?,?)').run(memberId,bookId,borrowDate.toISOString().split('T')[0],dueStr);
  db.prepare('UPDATE books SET available=available-1 WHERE id=?').run(bookId);
  res.json({ok:true,due:dueStr});
});

app.post('/api/return',(req,res)=>{
  const {memberId,bookId} = req.body;
  const b = db.prepare('SELECT * FROM borrows WHERE member_id=? AND book_id=? AND returned=0').get(memberId,bookId);
  if(!b) return res.status(400).json({error:'no active borrow found'});
  db.prepare('UPDATE borrows SET returned=1,return_date=? WHERE id=?').run(new Date().toISOString().split('T')[0],b.id);
  db.prepare('UPDATE books SET available=available+1 WHERE id=?').run(bookId);
  res.json({ok:true});
});

app.post('/api/renew',(req,res)=>{
  const {memberId,bookId,days} = req.body;
  const b = db.prepare('SELECT * FROM borrows WHERE member_id=? AND book_id=? AND returned=0').get(memberId,bookId);
  if(!b) return res.status(400).json({error:'no active borrow'});
  const due = new Date(b.due_date);
  due.setDate(due.getDate()+Math.min(Number(days)||7, Number(process.env.MAX_DAYS||30)));
  const dueStr = due.toISOString().split('T')[0];
  db.prepare('UPDATE borrows SET due_date=? WHERE id=?').run(dueStr,b.id);
  res.json({ok:true,due:dueStr});
});

// Reports: simple endpoints
app.get('/api/reports/summary',(req,res)=>{
  const titles = db.prepare('SELECT COUNT(*) as c FROM books').get().c;
  const copies = db.prepare('SELECT SUM(copies) as s FROM books').get().s||0;
  const available = db.prepare('SELECT SUM(available) as s FROM books').get().s||0;
  res.json({titles,copies,available});
});

app.get('/api/reports/overdue',(req,res)=>{
  const rows = db.prepare("SELECT b.id,bo.member_id,bo.book_id,bo.due_date,m.name as member,bo.borrow_date FROM borrows bo JOIN books b ON b.id=bo.book_id JOIN members m ON m.id=bo.member_id WHERE bo.returned=0 AND date(bo.due_date) < date('now')").all();
  res.json(rows);
});

// Transactions endpoint
app.get('/api/transactions',(req,res)=>{
  const rows = db.prepare("SELECT bo.id,bo.member_id,bo.book_id,bo.borrow_date,bo.due_date,bo.returned,bo.return_date,m.name as member,b.title as book FROM borrows bo JOIN members m ON m.id=bo.member_id JOIN books b ON b.id=bo.book_id ORDER BY bo.id DESC LIMIT 100").all();
  res.json(rows);
});

// Serve uploaded image path as static reference if exists
app.get('/assets/uploaded-image', (req,res)=>{
  const imgPath = path.join(__dirname,'/mnt/data/f23a3710-cd0c-4d33-8456-1cdef1b01f20.png');
  if(fs.existsSync(imgPath)) return res.sendFile(imgPath);
  res.status(404).send('not found');
});

app.listen(PORT,()=>console.log('Server running on',PORT));
