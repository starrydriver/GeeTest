from flask import Flask, request, jsonify, Response, stream_with_context
from flask_cors import CORS
import dotenv
from langchain_community.chat_models import ChatOpenAI
import os
import pandas as pd
import json  # 用于解析 .geo 列
from langchain_experimental.agents.agent_toolkits import create_pandas_dataframe_agent
from langchain.schema import HumanMessage, AIMessage
import sqlite3
from datetime import datetime
import uuid

app = Flask(__name__, static_folder='.')
CORS(app)

# --- 1. 环境设置 ---
try:
    dotenv.load_dotenv('mykey.env')
    api_key = os.getenv("OPENAI_API_KEY")
    base_url = os.getenv("OPENAI_BASE_URL")

    if not api_key:
        print("错误：未在 .env 文件中找到 OPENAI_API_KEY。")
        exit()

    os.environ['OPENAI_API_KEY'] = api_key
    if base_url:
        os.environ['OPENAI_BASE_URL'] = base_url

except Exception as e:
    print(f"加载环境变量时出错: {e}")
    exit()

# --- 2. 创建大模型实例 ---
try:
    llm = ChatOpenAI(model="gpt-4o-mini", temperature=0)
    print("AI 模型 (gpt-4o-mini) 加载成功！")

except Exception as e:
    print(f"创建 ChatOpenAI 实例时出错: {e}")
    exit()

# --- 3. 加载并预处理 data.csv ---
csv_file_path = "data.csv"
try:
    df = pd.read_csv(csv_file_path)
    print(f"成功加载数据文件: {csv_file_path}")

    # --- 数据预处理 ---
    # .geo 列是包含JSON的字符串，AI难以直接查询。
    # 我们将其解析为 'latitude' 和 'longitude' 两列。
    if '.geo' in df.columns:
        print("正在预处理 .geo 列...")
        # 修正JSON字符串中的双引号
        df['.geo'] = df['.geo'].apply(lambda x: x.replace('""', '"'))
        # 解析JSON并提取坐标
        geo_data = df['.geo'].apply(lambda x: json.loads(x)['coordinates'])
        df['longitude'] = geo_data.apply(lambda x: x[0])
        df['latitude'] = geo_data.apply(lambda x: x[1])
        # 删除原有的 .geo 列，因为它已被处理
        df = df.drop(columns=['.geo'])
        print("预处理完成，已添加 'latitude' 和 'longitude' 列。")

except FileNotFoundError:
    print(f"错误：找不到 CSV 文件 '{csv_file_path}'")
    print("请确保 file.csv 与您的 Python 脚本在同一目录下。")
    exit()
except Exception as e:
    print(f"加载或处理 CSV 时出错: {e}")
    exit()

# --- 4. 创建数据分析智能体 ---
try:
    print("正在创建数据分析智能体 (Agent)...")
    # 核心：创建 Pandas Agent
    
    # 添加详细的系统提示，帮助 Agent 更好地理解数据
    prefix = """
你是一个专业的数据分析助手。你正在分析一个包含以下列的数据集：
- 区域：地区名称（如：常郭乡、南大港管理区、黄骅镇等）
- 月份：时间（格式：YYYY-MM）
- NDVI均值：归一化植被指数，反映作物生长情况，值越高表示植被越茂盛
- 盐度均值：土壤盐度，负值表示盐度较低，正值表示盐度较高
- 降水均值(mm)：降水量
- 数据点数：采样点数量

重要提示：
1. 当用户询问某个区域时，请先用 df['区域'].unique() 查看所有可用区域名称
2. 使用精确匹配查询区域：df[df['区域'] == '区域名称']
3. NDVI值范围通常在-1到1之间，0.2-0.4表示作物生长良好
4. 盐度均值为负表示盐碱化程度较低，正值表示盐碱化
5. 分析时应结合NDVI、盐度、降水等多个指标
6. 提供数据分析时，请给出具体的数值和趋势分析
"""
    
    agent_executor = create_pandas_dataframe_agent(
        llm,
        df,  # 传入预处理后的 DataFrame
        verbose=True,
        allow_dangerous_code=True,  # 允许 Agent 执行 pandas 代码
        agent_type="openai-tools",  # 使用更现代的 'openai-tools' Agent
        prefix=prefix  # 添加系统提示
    )
    print("数据分析智能体创建成功！")

except Exception as e:
    print(f"创建 Agent 时出错: {e}")
    exit()

# --- 5. 数据库初始化 ---
DB_PATH = 'database/sessions.db'
os.makedirs('database', exist_ok=True)

def init_db():
    conn = sqlite3.connect(DB_PATH)
    c = conn.cursor()
    c.execute('''CREATE TABLE IF NOT EXISTS sessions
                 (id TEXT PRIMARY KEY, title TEXT, created_at TEXT)''')
    c.execute('''CREATE TABLE IF NOT EXISTS messages
                 (id INTEGER PRIMARY KEY AUTOINCREMENT,
                  session_id TEXT,
                  role TEXT,
                  content TEXT,
                  created_at TEXT,
                  FOREIGN KEY(session_id) REFERENCES sessions(id))''')
    conn.commit()
    conn.close()

init_db()

# --- 6. API 路由 ---
@app.route('/')
def index():
    return app.send_static_file('myai.html')

@app.route('/myai.js')
def serve_js():
    return app.send_static_file('myai.js')

@app.route('/sessions', methods=['GET'])
def get_sessions():
    conn = sqlite3.connect(DB_PATH)
    c = conn.cursor()
    c.execute('SELECT id, title, created_at FROM sessions ORDER BY created_at DESC')
    rows = c.fetchall()
    conn.close()
    
    sessions = [{'id': row[0], 'title': row[1], 'created_at': row[2]} for row in rows]
    return jsonify(sessions)

@app.route('/sessions/new', methods=['POST'])
def create_session():
    session_id = str(uuid.uuid4())
    created_at = datetime.now().isoformat()
    
    conn = sqlite3.connect(DB_PATH)
    c = conn.cursor()
    c.execute('INSERT INTO sessions (id, title, created_at) VALUES (?, ?, ?)',
              (session_id, '新对话', created_at))
    conn.commit()
    conn.close()
    
    return jsonify({'id': session_id, 'title': '新对话', 'created_at': created_at})

@app.route('/sessions/<session_id>', methods=['GET'])
def get_session(session_id):
    conn = sqlite3.connect(DB_PATH)
    c = conn.cursor()
    c.execute('SELECT role, content FROM messages WHERE session_id = ? ORDER BY created_at',
              (session_id,))
    rows = c.fetchall()
    conn.close()
    
    messages = [{'role': row[0], 'content': row[1]} for row in rows]
    return jsonify({'messages': messages})

@app.route('/sessions/<session_id>', methods=['DELETE'])
def delete_session(session_id):
    conn = sqlite3.connect(DB_PATH)
    c = conn.cursor()
    c.execute('DELETE FROM messages WHERE session_id = ?', (session_id,))
    c.execute('DELETE FROM sessions WHERE id = ?', (session_id,))
    conn.commit()
    conn.close()
    
    return jsonify({'success': True})

@app.route('/sessions/<session_id>/messages', methods=['POST'])
def save_message(session_id):
    data = request.json
    role = data.get('role')
    content = data.get('content')
    created_at = datetime.now().isoformat()
    
    conn = sqlite3.connect(DB_PATH)
    c = conn.cursor()
    c.execute('INSERT INTO messages (session_id, role, content, created_at) VALUES (?, ?, ?, ?)',
              (session_id, role, content, created_at))
    
    # 更新会话标题（如果是第一条用户消息）
    c.execute('SELECT COUNT(*) FROM messages WHERE session_id = ? AND role = "user"', (session_id,))
    if c.fetchone()[0] == 1:
        title = content[:20] + ('...' if len(content) > 20 else '')
        c.execute('UPDATE sessions SET title = ? WHERE id = ?', (title, session_id))
    
    conn.commit()
    conn.close()
    
    return jsonify({'success': True})

@app.route('/ask', methods=['POST'])
def ask():
    data = request.json
    question = data.get('question', '')
    
    if not question:
        return jsonify({'error': '问题不能为空'}), 400
    
    def generate():
        try:
            # 调用 Agent
            response = agent_executor.invoke({
                "input": question,
                "chat_history": []
            })
            
            answer = response['output']
            
            # 流式输出每个字符
            for char in answer:
                yield char
                
        except Exception as e:
            yield f"\n\n[错误: {str(e)}]"
    
    return Response(stream_with_context(generate()), mimetype='text/plain')

@app.route('/sources', methods=['POST'])
def get_sources():
    # 这里可以返回数据来源信息
    return jsonify({'sources': []})

# --- 7. 启动Web服务 ---
if __name__ == '__main__':
    print("\n--- AI 数据分析 Web 服务已启动 ---")
    print("请访问: http://127.0.0.1:5001")
    print("此服务独立于主服务器(5000端口)运行")
    print("-" * 50)
    # 关闭自动重载功能，避免数据库操作导致服务器重启
    app.run(debug=True, port=5001, host='0.0.0.0', use_reloader=False)
