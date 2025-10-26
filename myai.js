// 配置API基础URL - 根据环境自动判断
const API_BASE_URL = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1'
  ? 'http://localhost:5001'
  : 'http://localhost:5001'; // 生产环境可修改为实际域名

const messages = document.getElementById('messages');
const inputText = document.getElementById('inputText');
const sendBtn = document.getElementById('sendBtn');
const clearBtn = document.getElementById('clearBtn');
const toggleSources = document.getElementById('toggleSources');
const newChatBtn = document.getElementById('newChatBtn');
const historyList = document.getElementById('historyList');

let showSources = false;
let currentSessionId = null;
let sessions = [];
let currentAbortController = null;  // 用于取消请求

function scrollToBottom(){
  messages.scrollTop = messages.scrollHeight;
}

function createMessageEl(text, role){
  const el = document.createElement('div');
  el.className = 'msg ' + role;
  
  // 用户消息直接显示文本，AI消息使用markdown渲染
  if(role === 'user'){
    el.innerText = text;
  }else{
    // 使用marked库渲染markdown
    el.innerHTML = marked.parse(text || '');
  }
  
  const container = document.createElement('div');
  container.appendChild(el);
  return {container, el};
}

function appendUserMessage(text){
  const {container, el} = createMessageEl(text, 'user');
  messages.appendChild(container);
  scrollToBottom();
}

function appendAssistantPlaceholder(){
  const {container, el} = createMessageEl('', 'assistant');
  // 添加光标
  const cursor = document.createElement('span');
  cursor.className = 'cursor';
  el.appendChild(cursor);
  messages.appendChild(container);
  scrollToBottom();
  return el; // return bubble element
}

function updateAssistantEl(el, text){
  // 移除光标后追加文本，并使用markdown渲染
  const cursor = el.querySelector('.cursor');
  if(cursor) cursor.remove();
  el.innerHTML = marked.parse(text || '');
  scrollToBottom();
}

function appendAssistantTextChunk(el, chunk){
  // 在 bubble 中追加文本, 并实时渲染markdown
  // 先获取当前的纯文本内容（如果有的话）
  if(!el.dataset.rawText){
    el.dataset.rawText = '';
  }
  
  el.dataset.rawText += chunk;
  
  // 实时渲染markdown
  el.innerHTML = marked.parse(el.dataset.rawText);
  scrollToBottom();
}

function appendSourceList(sources){
  if(!sources || !sources.length) return;
  const meta = document.createElement('div');
  meta.className = 'meta';
  meta.innerText = '参考来源：';
  sources.slice(0,5).forEach((s, i)=>{
    const line = document.createElement('div');
    line.className = 'small';
    line.innerText = `${i+1}. ${s.slice(0,120)}`;
    meta.appendChild(line);
  });
  messages.appendChild(meta);
  scrollToBottom();
}

async function streamAnswer(question){
  const userMsg = question;
  appendUserMessage(userMsg);
  
  // 保存用户消息
  await saveMessage('user', userMsg);

  const assistantEl = appendAssistantPlaceholder();
  
  // 创建新的 AbortController
  currentAbortController = new AbortController();
  
  // 更改按钮状态为"停止"
  sendBtn.textContent = '停止';
  sendBtn.classList.add('stop');

  try{
    const resp = await fetch(`${API_BASE_URL}/ask`, {
      method: 'POST',
      headers: {'Content-Type':'application/json'},
      body: JSON.stringify({question, show_sources: showSources}),
      signal: currentAbortController.signal  // 添加取消信号
    });

    if(!resp.ok){
      const txt = await resp.text();
      updateAssistantEl(assistantEl, '出错: ' + resp.status + ' ' + txt);
      return;
    }

    const reader = resp.body.getReader();
    const decoder = new TextDecoder();
    let done = false;
    let accumulated = '';

    // 移除光标
    const cursor = assistantEl.querySelector('.cursor');
    if(cursor) cursor.remove();

    while(!done){
      const {value, done: d} = await reader.read();
      if(value){
        const chunk = decoder.decode(value, {stream:true});
        accumulated += chunk;
        // 实时显示
        appendAssistantTextChunk(assistantEl, chunk);
      }
      done = d;
    }
    
    // 保存助手回答
    await saveMessage('assistant', accumulated);

    // 保存最终的原始文本
    if(assistantEl.dataset.rawText){
      await saveMessage('assistant', assistantEl.dataset.rawText);
    }
    
    // 如果需要显示来源
    if(showSources){
      try{
        const sres = await fetch(`${API_BASE_URL}/sources`, {
          method:'POST',
          headers:{'Content-Type':'application/json'},
          body:JSON.stringify({question})
        });
        if(sres.ok){
          const data = await sres.json();
          appendSourceList(data.sources || []);
        }
      }catch(e){
        console.error('获取来源失败:', e);
      }
    }

  }catch(e){
    if(e.name === 'AbortError'){
      // 用户取消了请求
      const currentText = assistantEl.dataset.rawText || '';
      if(currentText){
        // 保存已生成的部分
        await saveMessage('assistant', currentText + '\n\n[已中断]');
      }
      updateAssistantEl(assistantEl, (currentText || '') + '\n\n[已中断]');
    }else{
      updateAssistantEl(assistantEl, '出错: ' + (e.message || e));
    }
  }finally{
    // 恢复按钮状态
    sendBtn.textContent = '发送';
    sendBtn.classList.remove('stop');
    currentAbortController = null;
  }
}

sendBtn.addEventListener('click', ()=>{
  // 如果正在生成，点击停止
  if(currentAbortController){
    currentAbortController.abort();
    return;
  }
  
  // 否则发送消息
  const q = inputText.value.trim();
  if(!q) return;
  inputText.value = '';
  streamAnswer(q);
});

inputText.addEventListener('keydown',(e)=>{
  if(e.key === 'Enter' && !e.shiftKey){
    e.preventDefault();
    sendBtn.click();
  }
});

clearBtn.addEventListener('click', ()=>{
  if(currentSessionId){
    deleteSession(currentSessionId);
  }
});

newChatBtn.addEventListener('click', ()=>{
  createNewSession();
});

toggleSources.addEventListener('click', ()=>{
  showSources = !showSources;
  toggleSources.innerText = showSources ? '显示来源 ✔' : '显示来源';
});

// 历史会话管理
async function loadSessions(){
  try{
    const resp = await fetch(`${API_BASE_URL}/sessions`);
    if(resp.ok){
      sessions = await resp.json();
      renderHistoryList();
      if(sessions.length > 0){
        loadSession(sessions[0].id);
      }else{
        createNewSession();
      }
    }
  }catch(e){
    console.error('加载会话失败:', e);
    createNewSession();
  }
}

function renderHistoryList(){
  historyList.innerHTML = '';
  sessions.forEach(s => {
    const item = document.createElement('div');
    item.className = 'history-item' + (s.id === currentSessionId ? ' active' : '');
    
    const title = document.createElement('div');
    title.className = 'history-title';
    title.innerText = s.title || '新对话';
    
    const delBtn = document.createElement('span');
    delBtn.className = 'history-del';
    delBtn.innerHTML = '🗑️';
    delBtn.onclick = (e) => {
      e.stopPropagation();
      deleteSession(s.id);
    };
    
    item.appendChild(title);
    item.appendChild(delBtn);
    item.onclick = () => loadSession(s.id);
    
    historyList.appendChild(item);
  });
}

async function createNewSession(){
  try{
    const resp = await fetch(`${API_BASE_URL}/sessions/new`, {method: 'POST'});
    if(resp.ok){
      const session = await resp.json();
      sessions.unshift(session);
      renderHistoryList();
      loadSession(session.id);
    }
  }catch(e){
    console.error('创建会话失败:', e);
  }
}

async function loadSession(sessionId){
  try{
    currentSessionId = sessionId;
    renderHistoryList();
    
    const resp = await fetch(`${API_BASE_URL}/sessions/${sessionId}`);
    if(resp.ok){
      const data = await resp.json();
      messages.innerHTML = '';
      
      if(data.messages && data.messages.length > 0){
        data.messages.forEach(msg => {
          const {container} = createMessageEl(msg.content, msg.role);
          messages.appendChild(container);
        });
      }else{
        // 只在新会话且无消息时显示欢迎语
        const {container} = createMessageEl('你好！我是数据分析助手，可以帮你分析CSV数据。请问有什么问题吗？', 'assistant');
        messages.appendChild(container);
      }
      scrollToBottom();
    }
  }catch(e){
    console.error('加载会话失败:', e);
  }
}

async function deleteSession(sessionId){
  if(!confirm('确认删除此对话？删除后无法恢复。')){
    return;
  }
  
  try{
    const resp = await fetch(`${API_BASE_URL}/sessions/${sessionId}`, {method: 'DELETE'});
    if(resp.ok){
      sessions = sessions.filter(s => s.id !== sessionId);
      renderHistoryList();
      
      if(currentSessionId === sessionId){
        if(sessions.length > 0){
          loadSession(sessions[0].id);
        }else{
          createNewSession();
        }
      }
    }
  }catch(e){
    console.error('删除会话失败:', e);
  }
}

async function saveMessage(role, content){
  if(!currentSessionId) return;
  
  try{
    await fetch(`${API_BASE_URL}/sessions/${currentSessionId}/messages`, {
      method: 'POST',
      headers: {'Content-Type':'application/json'},
      body: JSON.stringify({role, content})
    });
    
    // 更新会话标题
    const session = sessions.find(s => s.id === currentSessionId);
    if(session && !session.title){
      session.title = content.slice(0, 20) + (content.length > 20 ? '...' : '');
      renderHistoryList();
    }
  }catch(e){
    console.error('保存消息失败:', e);
  }
}

// 初始化加载会话
loadSessions();