import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { workNotices } from '../src/server.js';
import { mountChat } from '../src/chat.js';

test('桌面角标汇总授权聊天和工作待办，不更新在线状态', async t => {
  const app = express();
  let presence = 0;
  let pending = 2, messages = 1;
  const user = { id: 10, permissions: [], workflowAccess:{approve:['payment']}, branchIds: [3], chatAccess: { branch: 'write' } };
  app.use((req, res, next) => { req.user = user; next(); });
  const pool = { async query(sql, params) {
    if (sql.includes("CASE WHEN kind='changes'")) {
      assert.ok(sql.includes('assigned_reviewer_id'));
      assert.ok(params.includes(user.id));
      return {rows:[{category:'contracts', count:4}]};
    }
    if (sql.includes('FROM workflow_requests r')) {
      assert.deepEqual(params, [10, ['payment'], [3]]);
      return { rows: [{category:'workflow-payment',count:pending}] };
    }
    if (sql.includes('FROM workflow_messages')) {
      assert.deepEqual(params, [10]);
      return { rows: [{category:'workflow-messages',count:messages}] };
    }
    if (sql.startsWith('UPDATE sessions')) { presence++; return {}; }
    if (sql.includes('WITH accessible_groups')) {
      assert.deepEqual(params, [[3], false, true, 10]);
      return { rows: [{kind:'branch', id:3, unread:2, latestUnreadId:'19'}] };
    }
    assert.ok(sql.includes('chat_direct_threads'));
    return { rows: [{kind:'direct', id:7, unread:4, latestUnreadId:'20'}] };
  }};
  mountChat(app, {pool, workNotices});
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await new Promise((resolve,reject) => server.once('listening',resolve).once('error',reject));
  const read = async path => {
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/chat/' + path);
    assert.equal(response.status, 200);
    return response.json();
  };
  assert.deepEqual(await read('unread'), {unread:9});
  assert.equal(presence, 0);
  const full = await read('groups');
  assert.equal(full.unread, 6);
  assert.equal(full.latestUnreadId, '20');
  assert.equal(presence, 1);
  user.chatAccess = {};
  assert.deepEqual(await read('unread'), {unread:3});
  messages = 0;
  assert.deepEqual(await read('unread'), {unread:2});
  pending = 0;
  user.permissions = ['business.read','contract.review'];
  assert.deepEqual(await read('unread'), {unread:4});
  user.permissions = ['business.read'];
  assert.deepEqual(await read('unread'), {unread:0});
  assert.equal(presence, 1);
});
