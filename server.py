# server.py
from flask import Flask, jsonify, request
from flask_cors import CORS
import pandas as pd
import json
import os
from datetime import datetime
import subprocess
import threading
import sys
import traceback

# 独立测试模式开关（生成地图HTML） 暂时保留
STANDALONE_TEST_MODE = os.environ.get('STANDALONE_TEST', 'false').lower() == 'true'

# 新增：默认向后查询的年数（可通过环境变量覆盖）
DEFAULT_YEARS = int(os.environ.get('DEFAULT_YEARS', 1))  # 默认近2年

# 新增：默认每月采样点数（可通过环境变量覆盖）
DEFAULT_NUM_SAMPLES = int(os.environ.get('DEFAULT_NUM_SAMPLES', 1000))  # 默认每月1000个点

# 区域GeoJSON文件列表（用于将坐标映射到乡镇/街道）
regionFiles = [
    'geo_临港化工园区.json','geo_南大港管理区.json','geo_南排河镇.json','geo_吕桥镇.json','geo_国营中捷农场.json','geo_官庄乡.json','geo_常郭乡.json','geo_新村回族乡.json','geo_旧城镇.json','geo_滕庄子乡.json','geo_羊三木回族乡.json','geo_羊二庄回族乡.json','geo_骅东街道.json','geo_骅中街道.json','geo_骅西街道.json','geo_黄骅港开发区.json','geo_黄骅镇.json','geo_齐家务乡.json'
]

import ee

app = Flask(__name__)

# 配置CORS，允许所有来源（整合自server2.py）
cors = CORS(app, resources={
    r"/*": {
        "origins": "*",
        "methods": ["GET", "POST", "OPTIONS"],
        "allow_headers": ["Content-Type", "Authorization"]
    }
})

# 在内存中存储最新的环境数据
latest_environment_data = {
    'data': [],
    'statistics': {},
    'timestamp': None
}

# 存储详细的月度数据(供后续分析使用)
monthly_detailed_data = {
    'data': [],  # 包含每个月每个点的数据
    'metadata': {},  # 元数据(时间范围、采样点数等)
    'timestamp': None
}

# 新增：时间预警缓存（整合自server2.py）
time_warning_cache = {
    'data': None,
    'timestamp': None,
    'params': None
}

# 新增：区域数据缓存（整合自server2.py）
regions_cache = None

# GEE初始化状态
gee_initialized = False

def initialize_gee_once():
    """只初始化一次GEE（线程安全）"""
    global gee_initialized
    try:
        # 检查是否已经初始化
        if gee_initialized:
            return True
        
        # 尝试初始化
        print("🚀 正在初始化GEE...")
        ee.Initialize(project='mytest-475014')
        gee_initialized = True
        print("✅ GEE初始化成功!")
        return True
    except ee.ee_exception.EEException as e:
        # 如果错误信息表明已经初始化，直接返回成功
        if 'already initialized' in str(e).lower():
            gee_initialized = True
            print("✅ GEE已初始化")
            return True
        print(f"❌ GEE初始化失败: {e}")
        traceback.print_exc()
        gee_initialized = False
        return False
    except Exception as e:
        print(f"❌ GEE初始化失败: {e}")
        traceback.print_exc()
        gee_initialized = False
        return False

@app.route('/api/upload', methods=['POST'])
def upload_data():
    """接收从GEE分析脚本发送的数据"""
    global latest_environment_data
    try:
        received_data = request.json
        
        # 处理数据格式
        data = []
        for index, item in enumerate(received_data.get('samples', [])):
            data.append({
                'index': index,
                'coordinates': [item['longitude'], item['latitude']],
                'ndvi': float(item['NDVI']) if item.get('NDVI') is not None else 0,
                'salinity': float(item['Salinity']) if item.get('Salinity') is not None else 0,
                'temperature': float(item['Temperature']) if item.get('Temperature') is not None else 0,
                'precipitation': float(item['Precipitation']) if item.get('Precipitation') is not None else 0,
                'name': f"点{index + 1}"
            })
        
        # 计算统计信息
        df_data = pd.DataFrame(data)
        stats = {
            'totalPoints': len(data),
            'avgNDVI': float(df_data['ndvi'].mean()) if len(data) > 0 else 0,
            'avgSalinity': float(df_data['salinity'].mean()) if len(data) > 0 else 0,
            'avgTemperature': float(df_data['temperature'].mean()) if len(data) > 0 else 0,
            'avgPrecipitation': float(df_data['precipitation'].mean()) if len(data) > 0 else 0
        }
        
        # 更新全局数据
        latest_environment_data = {
            'data': data,
            'statistics': stats,
            'timestamp': datetime.now().isoformat()
        }
        
        print(f"✅ 接收到 {len(data)} 个采样点数据")
        print(f"📊 统计信息: {stats}")
        
        return jsonify({
            'success': True,
            'message': f'成功接收 {len(data)} 个采样点数据',
            'timestamp': latest_environment_data['timestamp']
        })
    except Exception as e:
        print(f"❌ 接收数据失败: {e}")
        return jsonify({'success': False, 'error': str(e)}), 500

@app.route('/api/data', methods=['GET'])
def get_environment_data():
    """获取环境数据API - 从内存返回"""
    global latest_environment_data
    try:
        if not latest_environment_data['data']:
            return jsonify({
                'success': False,
                'error': '暂无数据，请先运行GEE分析脚本'
            }), 404
        
        return jsonify({
            'success': True,
            'data': latest_environment_data['data'],
            'statistics': latest_environment_data['statistics'],
            'timestamp': latest_environment_data['timestamp']
        })
    except Exception as e:
        return jsonify({'success': False, 'error': str(e)}), 500

@app.route('/api/health', methods=['GET'])
def health_check():
    """健康检查端点"""
    return jsonify({'status': 'healthy', 'timestamp': datetime.now().isoformat()})

@app.route('/api/salinity-alert', methods=['POST'])
def get_salinity_alert_areas():
    """获取盐碱预警区域数据（整合自server2.py）"""
    global latest_environment_data
    try:
        if not latest_environment_data['data']:
            return jsonify({
                'success': False,
                'error': '暂无数据，请先运行GEE分析脚本'
            }), 404
        
        data = request.json or {}
        salinity_threshold = float(data.get('salinityThreshold', 0.6))
        ndvi_threshold = float(data.get('ndviThreshold', 0.3))
        
        # 筛选高风险点
        risk_points = []
        for point in latest_environment_data['data']:
            salinity_risk = 0
            ndvi_risk = 0
            
            # 计算盐度风险
            if point.get('salinity', 0) > salinity_threshold:
                salinity_risk = (point['salinity'] - salinity_threshold) / (1.0 - salinity_threshold)
            
            # 计算NDVI风险（NDVI越低，植被越稀疏，盐碱化风险越高）
            if point.get('ndvi', 0) < ndvi_threshold:
                ndvi_risk = (ndvi_threshold - point['ndvi']) / ndvi_threshold
            
            # 综合风险评分
            total_risk = (salinity_risk + ndvi_risk) / 2
            
            if total_risk > 0:
                risk_points.append({
                    'coordinates': point['coordinates'],
                    'salinity': point.get('salinity', 0),
                    'ndvi': point.get('ndvi', 0),
                    'salinityRisk': salinity_risk,
                    'ndviRisk': ndvi_risk,
                    'totalRisk': total_risk,
                    'region': point.get('region', '未知区域')
                })
        
        print(f"✅ 识别出 {len(risk_points)} 个高风险点")
        
        return jsonify({
            'success': True,
            'data': risk_points,
            'statistics': {
                'totalRiskPoints': len(risk_points),
                'salinityThreshold': salinity_threshold,
                'ndviThreshold': ndvi_threshold
            },
            'timestamp': datetime.now().isoformat()
        })
        
    except Exception as e:
        print(f"❌ 获取盐碱预警数据失败: {e}")
        return jsonify({'success': False, 'error': str(e)}), 500

@app.route('/api/monthly-data', methods=['GET'])
def get_monthly_data():
    """获取详细的月度数据API - 用于后续数据分析"""
    global monthly_detailed_data
    try:
        if not monthly_detailed_data['data']:
            return jsonify({
                'success': False,
                'error': '暂无月度数据，请先查询时间范围'
            }), 404
        
        return jsonify({
            'success': True,
            'data': monthly_detailed_data['data'],
            'metadata': monthly_detailed_data['metadata'],
            'timestamp': monthly_detailed_data['timestamp']
        })
    except Exception as e:
        return jsonify({'success': False, 'error': str(e)}), 500

@app.route('/api/query-month', methods=['POST'])
def query_specific_month():
    """从内存中查询指定月份的数据(快速查询,不调用GEE)"""
    global monthly_detailed_data
    try:
        data = request.json or {}
        target_month = data.get('month')  # 格式: YYYY-MM
        
        if not target_month:
            return jsonify({
                'success': False,
                'error': '请提供month参数(格式: YYYY-MM)'
            }), 400
        
        if not monthly_detailed_data['data']:
            return jsonify({
                'success': False,
                'error': '暂无缓存数据,请稍后重试'
            }), 404
        
        # 从内存中筛选指定月份的数据
        month_data = [item for item in monthly_detailed_data['data'] if item.get('month') == target_month]
        
        if not month_data:
            return jsonify({
                'success': False,
                'error': f'未找到 {target_month} 的数据,可用范围: {monthly_detailed_data["metadata"].get("startDate")} 到 {monthly_detailed_data["metadata"].get("endDate")}'
            }), 404
        
        # 计算该月的统计数据
        df = pd.DataFrame(month_data)
        stats = {
            'totalPoints': len(month_data),
            'avgNDVI': float(df['ndvi'].mean()),
            'avgSalinity': float(df['salinity'].mean()),
            'avgTemperature': float(df['temperature'].mean()),
            'avgPrecipitation': float(df['precipitation'].mean())
        }
        
        print(f"✅ 从内存返回 {target_month} 的 {len(month_data)} 条数据")
        
        return jsonify({
            'success': True,
            'data': month_data,
            'statistics': stats,
            'month': target_month,
            'timestamp': datetime.now().isoformat()
        })
        
    except Exception as e:
        print(f"❌ 查询月份数据失败: {e}")
        traceback.print_exc()
        return jsonify({
            'success': False,
            'error': str(e)
        }), 500

def run_gee_analysis():
    """在后台线程中运行GEE分析脚本"""
    try:
        print("\n🔄 正在后台运行GEE分析脚本...")
        
        # 获取当前Python解释器路径
        python_exe = sys.executable
        script_path = os.path.join(os.path.dirname(__file__), 'test.py')
        
        # 设置环境变量强制使用UTF-8编码
        env = os.environ.copy()
        env['PYTHONIOENCODING'] = 'utf-8'
        
        # 运行test.py
        process = subprocess.Popen(
            [python_exe, script_path],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            encoding='utf-8',
            errors='replace',  # 替换无法编码的字符
            bufsize=1,
            env=env
        )
        
        # 实时输出
        print("=" * 50)
        print("GEE分析脚本输出:")
        print("=" * 50)
        
        for line in process.stdout:
            try:
                print(f"[GEE] {line.strip()}")
            except UnicodeEncodeError:
                # 如果还是有编码错误，跳过emoji
                print(f"[GEE] {line.encode('ascii', 'ignore').decode('ascii').strip()}")
        
        process.wait()
        
        if process.returncode == 0:
            print("\n✅ GEE分析脚本执行完成")
        else:
            stderr_output = process.stderr.read()
            print(f"\n❌ GEE分析脚本执行失败")
            print(f"错误信息: {stderr_output}")
            
    except Exception as e:
        print(f"\n❌ 运行GEE分析脚本时出错: {e}")

@app.route('/api/trigger-analysis', methods=['POST'])
def trigger_analysis():
    """手动触发GEE分析"""
    try:
        # 在新线程中运行分析
        thread = threading.Thread(target=run_gee_analysis, daemon=True)
        thread.start()
        
        return jsonify({
            'success': True,
            'message': 'GEE分析已在后台启动'
        })
    except Exception as e:
        return jsonify({'success': False, 'error': str(e)}), 500

@app.route('/api/query-timerange', methods=['POST'])
def query_timerange():
    """根据时间范围查询GEE数据"""
    try:
        data = request.json or {}
        # 如果前端未传入 startDate/endDate，使用基于当前日期的近 DEFAULT_YEARS 年范围
        today = datetime.now().date()
        default_end = today.strftime('%Y-%m-%d')
        start_year = today.year - DEFAULT_YEARS + 1
        default_start = f"{start_year}-01-01"

        start_date = data.get('startDate', default_start)
        end_date = data.get('endDate', default_end)
        num_samples = int(data.get('numSamples', DEFAULT_NUM_SAMPLES))  # 默认使用环境变量/常量

        print(f"\n{'='*60}")
        print(f"🔍 收到时间范围查询请求")
        print(f"   开始日期: {start_date}")
        print(f"   结束日期: {end_date}")
        print(f"   采样数量: {num_samples}")
        print(f"{'='*60}\n")

        # 确保GEE已初始化
        if not initialize_gee_once():
            error_msg = 'GEE初始化失败，请检查认证配置'
            print(f"❌ {error_msg}")
            return jsonify({
                'success': False,
                'error': error_msg
            }), 500

        # 调用查询函数
        result = run_gee_query_sync(start_date, end_date, num_samples)

        if result and result.get('data'):
            print(f"\n✅ 查询成功，准备返回 {len(result['data'])} 个数据点\n")
            return jsonify({
                'success': True,
                'data': result['data'],
                'statistics': result['statistics'],
                'dateRange': {
                    'start': start_date,
                    'end': end_date
                },
                'timestamp': datetime.now().isoformat()
            })
        else:
            error_msg = '查询失败，未获取到数据'
            print(f"❌ {error_msg}")
            return jsonify({
                'success': False,
                'error': error_msg
            }), 500
            
    except Exception as e:
        error_msg = f"时间范围查询失败: {str(e)}"
        print(f"\n❌ {error_msg}")
        traceback.print_exc()
        return jsonify({
            'success': False, 
            'error': error_msg
        }), 500

def run_gee_query_sync(start_date, end_date, num_samples):
    """同步执行GEE查询（用于API调用）- 按月获取详细数据"""
    global monthly_detailed_data
    try:
        from datetime import timedelta
        try:
            from dateutil.relativedelta import relativedelta
        except ImportError:
            print("⚠️  未安装dateutil库,请运行: pip install python-dateutil")
            # 使用标准库的简单月份计算
            def add_months(date, months):
                month = date.month - 1 + months
                year = date.year + month // 12
                month = month % 12 + 1
                day = min(date.day, [31,29,31,30,31,30,31,31,30,31,30,31][month-1])
                return date.replace(year=year, month=month, day=day)
            relativedelta = lambda months: None  # 占位符
        
        from datetime import datetime as dt
        
        # 确保GEE已初始化（在当前线程中）
        if not initialize_gee_once():
            print("❌ GEE初始化失败，无法执行查询")
            return None
        
        # 执行查询
        print(f"📊 开始查询 {start_date} 到 {end_date} 的数据（采样{num_samples}个点）...")
        print(f"   将按月份分别获取数据并保存详细CSV文件")
        
        roi = ee.FeatureCollection('projects/mytest-475014/assets/hh')
        # 生成一次全局规则网格（500m），并在此基础上随机选择总共 num_samples 个采样点
        print('  ✓ 生成全局规则网格并抽取固定采样点...')
        roi_geom = roi.geometry()
        step_m = ee.Number(500)
        pi = ee.Number(3.141592653589793)
        center = roi_geom.centroid(1)
        center_lat = ee.Number(center.coordinates().get(1))
        lat_step_deg = step_m.divide(111320.0)
        lon_meter_per_deg = ee.Number(111320.0).multiply(center_lat.multiply(pi).divide(180).cos())
        lon_step_deg = step_m.divide(lon_meter_per_deg)
        bounds = roi_geom.bounds(1)
        ring = ee.List(ee.List(bounds.coordinates()).get(0))
        ll = ee.List(ring.get(0)); ur = ee.List(ring.get(2))
        xmin = ee.Number(ll.get(0)); ymin = ee.Number(ll.get(1))
        xmax = ee.Number(ur.get(0)); ymax = ee.Number(ur.get(1))
        lon_seq = ee.List.sequence(xmin, xmax, lon_step_deg)
        lat_seq = ee.List.sequence(ymin, ymax, lat_step_deg)
        grid_list = lat_seq.map(lambda lat: lon_seq.map(lambda lon: ee.Feature(ee.Geometry.Point([lon, lat]))))
        full_grid_fc = ee.FeatureCollection(ee.List(grid_list).flatten()).filterBounds(roi_geom)

        # 如果请求的总样点数大于0，则从全网格中随机抽取该数量的点，作为master_grid
        try:
            total_requested = int(num_samples)
        except Exception:
            total_requested = None
        if total_requested and total_requested > 0:
            master_grid_fc = full_grid_fc.randomColumn('rand', 123).sort('rand').limit(total_requested)
        else:
            master_grid_fc = full_grid_fc

        master_count = int(master_grid_fc.size().getInfo() or 0)
        print(f'  • master 网格点数 (限制后): {master_count}')

        # 生成月份列表并按月对 master_grid_fc 采样
        months = []
        current = dt.strptime(start_date, '%Y-%m-%d').replace(day=1)
        end_dt = dt.strptime(end_date, '%Y-%m-%d')
        
        try:
            # 尝试使用relativedelta
            while current <= end_dt:
                months.append(current)
                current = current + relativedelta(months=1)
        except:
            # 降级使用简单的月份计算
            while current <= end_dt:
                months.append(current)
                current = add_months(current, 1)
        
        print(f"\n  📅 将查询 {len(months)} 个月的数据")
        
        # 将请求的总样点数均分到每个月（用于记录），但实际采样点为 master_grid_fc 的这些坐标
        import math
        samples_per_month = max(1, int(math.ceil((master_count) / max(1, len(months)))))
        print(f'  每月目标（用于记录）: {samples_per_month} (master 总点: {master_count})')

        # 存储所有月份的数据
        all_monthly_data = []
        aggregated_data_for_display = []

        # 并行执行每个月的查询以加速（每个线程内确保初始化GEE）
        from concurrent.futures import ThreadPoolExecutor, as_completed
        max_workers = int(os.environ.get('MAX_WORKERS', 4))
        print(f"  ✓ 使用并行查询, 最大并发: {max_workers}")

        # 预先加载区域数据（用于后续给每个点分配region）
        geo_dir = os.path.join(os.path.dirname(__file__), 'Geo')
        regions = load_regions_from_geo(geo_dir)
        print(f"  ✓ 已加载 {len(regions)} 个区域用于坐标匹配")

        def month_worker(month_start):
            # 在线程内确保初始化GEE
            initialize_gee_once()
            # 计算月末
            try:
                from dateutil.relativedelta import relativedelta as rd
                month_end = month_start + rd(months=1) - rd(days=1)
            except:
                if month_start.month == 12:
                    month_end = month_start.replace(year=month_start.year+1, month=1, day=1) - timedelta(days=1)
                else:
                    month_end = month_start.replace(month=month_start.month+1, day=1) - timedelta(days=1)
            month_str = month_start.strftime('%Y-%m')
            try:
                res = query_single_month(roi, month_start.strftime('%Y-%m-%d'), month_end.strftime('%Y-%m-%d'), samples_per_month, grid_fc=master_grid_fc)
                if res and res.get('data'):
                    for p in res['data']:
                        p['month'] = month_str
                        # 立即计算并添加 region 字段
                        coords = p.get('coordinates') or []
                        if len(coords) >= 2:
                            lon, lat = float(coords[0]), float(coords[1])
                            p['region'] = find_region_for_coord(lon, lat, regions)
                        else:
                            p['region'] = None
                    return (month_str, res['data'], None)
                else:
                    return (month_str, [], 'no_data')
            except Exception as e:
                return (month_str, [], str(e))

        # 提交任务并收集结果
        futures = []
        with ThreadPoolExecutor(max_workers=max_workers) as executor:
            for month_start in months:
                futures.append(executor.submit(month_worker, month_start))

            completed = 0
            for fut in as_completed(futures):
                month_str, month_data, err = fut.result()
                completed += 1
                if err:
                    print(f"     ⚠️ 月 {month_str} 获取失败: {err}")
                else:
                    all_monthly_data.extend(month_data)
                    aggregated_data_for_display.extend(month_data)
                    print(f"     ✓ 月 {month_str} 完成, 获取 {len(month_data)} 个点 ({completed}/{len(months)})")

        if not all_monthly_data:
            print("❌ 未获取到任何月度数据")
            return None
        
        # 保存详细的月度数据到CSV（排除温度列，包含region字段）
        print(f"\n  💾 保存详细月度数据到CSV...")
        csv_filename = f"monthly_data_{start_date}_to_{end_date}.csv"
        csv_path = os.path.join(os.path.dirname(__file__), csv_filename)
        
        df_monthly = pd.DataFrame(all_monthly_data)
        
        # 统计 region 字段分布
        if 'region' in df_monthly.columns:
            region_counts = df_monthly['region'].value_counts()
            print(f"    ✓ Region 字段分布:")
            for region_name, count in region_counts.head(10).items():
                print(f"       - {region_name}: {count} 条记录")
        else:
            print(f"    ⚠️ 警告：数据中缺少 region 字段")

        # 排除温度列，并确保包含 region 字段
        columns_to_save = [col for col in df_monthly.columns if col != 'temperature']
        df_monthly[columns_to_save].to_csv(csv_path, index=False, encoding='utf-8-sig')
        print(f"     ✓ 已保存 {len(all_monthly_data)} 条记录到: {csv_filename} (已包含 region 字段，且不含温度数据)")
        
        # 计算聚合统计(用于前端显示)
        df_agg = pd.DataFrame(aggregated_data_for_display)
        
        # 将 coordinates 列表转换为字符串用于分组
        df_agg['coord_key'] = df_agg['coordinates'].apply(lambda x: f"{x[0]:.6f},{x[1]:.6f}")
        
        # 按采样点位置分组,计算时间平均值(用于地图显示)
        display_data = []
        grouped = df_agg.groupby('coord_key')
        
        for idx, (coord_key, group) in enumerate(grouped):
            # 使用第一个点的坐标作为代表
            coords = group.iloc[0]['coordinates']
            # 获取该点的region信息（整合自server2.py）
            region = group.iloc[0].get('region', None)
            display_data.append({
                'index': idx,
                'coordinates': coords,
                'ndvi': float(group['ndvi'].mean()),
                'salinity': float(group['salinity'].mean()),
                'temperature': float(group['temperature'].mean()),
                'precipitation': float(group['precipitation'].mean()),  # 降水也用平均值
                'name': f"点{idx + 1}",
                'monthCount': len(group),  # 该点的月份数据量
                'region': region  # 添加region字段
            })
        
        stats = {
            'totalPoints': len(display_data),
            'avgNDVI': float(df_agg['ndvi'].mean()) if len(df_agg) > 0 else 0,
            'avgSalinity': float(df_agg['salinity'].mean()) if len(df_agg) > 0 else 0,
            'avgTemperature': float(df_agg['temperature'].mean()) if len(df_agg) > 0 else 0,
            'avgPrecipitation': float(df_agg['precipitation'].mean()) if len(df_agg) > 0 else 0,
            'totalMonths': len(months),
            'totalRecords': len(all_monthly_data)
        }
        
        # 更新全局月度数据(供API访问)
        monthly_detailed_data = {
            'data': all_monthly_data,
            'metadata': {
                'startDate': start_date,
                'endDate': end_date,
                'totalMonths': len(months),
                'totalRecords': len(all_monthly_data),
                'samplesPerMonth': samples_per_month,
                'samplesRequestedTotal': num_samples,
                'masterGridCount': master_count,
                'csvFile': csv_filename
            },
            'timestamp': datetime.now().isoformat()
        }
        
        # 同时更新 latest_environment_data，使 /api/data 接口可用
        global latest_environment_data
        latest_environment_data = {
            'data': display_data,
            'statistics': stats,
            'timestamp': datetime.now().isoformat()
        }
        
        print(f"\n✅ 查询完成")
        print(f"   总月份数: {len(months)}")
        print(f"   总记录数: {len(all_monthly_data)}")
        print(f"   显示点数: {len(display_data)}")
        print(f"   平均NDVI: {stats['avgNDVI']:.4f}")
        print(f"   平均温度: {stats['avgTemperature']:.2f}°C")
        
        return {
            'data': display_data,
            'statistics': stats
        }
        
    except Exception as e:
        print(f"❌ GEE查询失败: {e}")
        traceback.print_exc()
        return None

def query_single_month(roi, start_date, end_date, num_samples, grid_fc=None):
    """查询单个月份的数据（规则网格采样 + sampleRegions）
    如果传入 grid_fc（FeatureCollection），则使用该集合作为采样点集合；
    否则按原逻辑生成规则网格并可根据 num_samples 限制数量。
    """
    try:
        roi_geom = roi.geometry()
        # 如果未传入 grid_fc，则生成规则网格
        if grid_fc is None:
            # 生成规则网格（与之前逻辑相同）
            step_m = ee.Number(500)
            pi = ee.Number(3.141592653589793)
            center = roi_geom.centroid(1)
            center_lat = ee.Number(center.coordinates().get(1))
            lat_step_deg = step_m.divide(111320.0)
            lon_meter_per_deg = ee.Number(111320.0).multiply(center_lat.multiply(pi).divide(180).cos())
            lon_step_deg = step_m.divide(lon_meter_per_deg)
            bounds = roi_geom.bounds(1)
            ring = ee.List(ee.List(bounds.coordinates()).get(0))
            ll = ee.List(ring.get(0)); ur = ee.List(ring.get(2))
            xmin = ee.Number(ll.get(0)); ymin = ee.Number(ll.get(1))
            xmax = ee.Number(ur.get(0)); ymax = ee.Number(ur.get(1))
            lon_seq = ee.List.sequence(xmin, xmax, lon_step_deg)
            lat_seq = ee.List.sequence(ymin, ymax, lat_step_deg)
            grid_list = lat_seq.map(lambda lat: lon_seq.map(lambda lon: ee.Feature(ee.Geometry.Point([lon, lat]))))
            grid_fc = ee.FeatureCollection(ee.List(grid_list).flatten()).filterBounds(roi_geom)
            # 如果传入了 num_samples，则限制规则网格点数量为该值
            try:
                if int(num_samples) > 0:
                    grid_fc = grid_fc.limit(int(num_samples))
            except Exception:
                pass
        else:
            # 使用传入的 grid_fc（master grid），无需再 limit
            pass

        # ===== 指数影像计算（与原逻辑等价） =====
        # NDVI
        try:
            l8_col = (ee.ImageCollection('LANDSAT/LC08/C02/T1_L2')
                      .filterBounds(roi_geom)
                      .filterDate(start_date, end_date)
                      .filter(ee.Filter.lt('CLOUD_COVER', 100)))
            if l8_col.size().gt(0).getInfo():
                l8 = l8_col.median().clip(roi_geom)
                ndvi = l8.normalizedDifference(['SR_B5', 'SR_B4']).rename('NDVI')
            else:
                ndvi = ee.Image.constant(0.0).clip(roi_geom).rename('NDVI')
        except Exception:
            ndvi = ee.Image.constant(0.0).clip(roi_geom).rename('NDVI')

        # Salinity - 计算盐碱化指数（整合自server2.py，保留原始NDI范围[-1,1]）
        try:
            s2_col = (ee.ImageCollection('COPERNICUS/S2_SR_HARMONIZED')
                      .filterBounds(roi_geom)
                      .filterDate(start_date, end_date)
                      .filter(ee.Filter.lt('CLOUDY_PIXEL_PERCENTAGE', 100)))
            if s2_col.size().gt(0).getInfo():
                s2 = s2_col.median().clip(roi_geom)
                # 计算NDI指数 (B11 - B8) / (B11 + B8)，范围[-1, 1]
                salinity = s2.expression('(B11 - B8) / (B11 + B8)', {
                    'B11': s2.select('B11'),
                    'B8': s2.select('B8')
                }).rename('Salinity')
            elif 'l8' in locals():
                # 使用Landsat 8的NIR和SWIR1波段计算NDI
                salinity = l8.expression('(B6 - B5) / (B6 + B5)', {
                    'B6': l8.select('SR_B6'),
                    'B5': l8.select('SR_B5')
                }).rename('Salinity')
            else:
                salinity = ee.Image.constant(0.0).clip(roi_geom).rename('Salinity')
        except Exception:
            salinity = ee.Image.constant(0.0).clip(roi_geom).rename('Salinity')
        
        # 温度数据(使用Landsat)
        try:
            # 使用Landsat 8计算温度
            landsat_col = (ee.ImageCollection('LANDSAT/LC08/C02/T1_L2')
                          .filterBounds(roi_geom)
                          .filterDate(start_date, end_date)
                          .filter(ee.Filter.lt('CLOUD_COVER', 20)))
            
            landsat_count = landsat_col.size().getInfo()
            
            if landsat_count > 0:
                def calculate_landsat_temperature(img):
                    # 选择热红外波段
                    thermal = img.select('ST_B10')
                    # 转换为摄氏度 - 使用与官方控制台相同的公式
                    temperature = thermal.multiply(0.00341802).add(149.0).subtract(273.15)
                    return temperature.rename('Temperature').copyProperties(img, ['system:time_start', 'CLOUD_COVER'])
                
                landsat_temp = landsat_col.map(calculate_landsat_temperature)
                temperature = landsat_temp.mean().clip(roi_geom).rename('Temperature')
            else:
                # 没有数据时直接返回999
                temperature = ee.Image.constant(999).clip(roi_geom).rename('Temperature')
        except Exception:
            # 出现异常时返回999
            temperature = ee.Image.constant(999).clip(roi_geom).rename('Temperature')

        # 降水数据
        try:
            chirps_col = (ee.ImageCollection('UCSB-CHG/CHIRPS/DAILY')
                        .filterBounds(roi_geom)
                        .filterDate(start_date, end_date))
            
            chirps_count = chirps_col.size().getInfo()
            
            if chirps_count > 0:
                precipitation = chirps_col.sum().clip(roi_geom).rename('Precipitation')
            else:
                precipitation = ee.Image.constant(50).clip(roi_geom).rename('Precipitation')
        except Exception:
            precipitation = ee.Image.constant(50).clip(roi_geom).rename('Precipitation')
        
        # 关键：unmask + 重投影，避免掩膜导致角落无点
        ndvi = ndvi.unmask(-999)
        salinity = salinity.unmask(0)
        temperature = temperature.unmask(15)
        precipitation = precipitation.unmask(0)

        allIndices = ee.Image.cat([ndvi, salinity, temperature, precipitation]) \
            .reproject(crs='EPSG:4326', scale=500)

        # 用规则点采样（sampleRegions），尺度500m
        samplePoints = allIndices.sampleRegions(
            collection=grid_fc,
            properties=[],
            scale=500,
            geometries=True,
            tileScale=4
        )
        
        # 分批拉取 samplePoints 的内容
        try:
            sp = samplePoints.randomColumn('rand', 123).sort('rand')
            total = int(sp.size().getInfo() or 0)
            target_total = total
            print(f"     • 本次采样点数: {total}")
            batch_size = 3000
            collected = 0
            prev_rand = -1.0
            data = []
            while collected < target_total:
                need = min(batch_size, target_total - collected)
                subset = sp.filter(ee.Filter.gt('rand', prev_rand)).limit(need)
                features = subset.getInfo().get('features', [])
                if not features:
                    break
                for feature in features:
                    props = feature['properties']
                    geometry = feature['geometry']
                    data.append({
                        'index': len(data),
                        'coordinates': [geometry['coordinates'][0], geometry['coordinates'][1]],
                        'ndvi': float(props.get('NDVI', 0)),
                        'salinity': float(props.get('Salinity', 0)),
                        'temperature': float(props.get('Temperature', 0)),
                        'precipitation': float(props.get('Precipitation', 0)),
                        'name': f"点{len(data) + 1}",
                    })
                collected += len(features)
                prev_rand = float(features[-1]['properties'].get('rand', prev_rand))
                print(f"       - 已取 {collected}/{target_total}")
        except Exception as be:
            print(f"     ❌ 分批提取失败: {be}")
            return None

        return {'data': data, 'statistics': {}}
    except Exception as e:
        print(f"     ❌ 月度查询失败: {e}")
        return None

# ---------- 区域检测工具（纯Python, 射线法） ----------
import json

def load_regions_from_geo(geo_dir):
    """从 Geo 目录加载所有 region 文件，返回 regions 列表：
    [{'name': '常郭乡', 'polygons': [ [ring1, ring2, ...], ... ] }, ...]
    每个 ring 为 [(lon,lat), ...]
    """
    regions = []
    for fname in regionFiles:
        path = os.path.join(geo_dir, fname)
        try:
            with open(path, 'r', encoding='utf-8') as f:
                obj = json.load(f)
        except Exception:
            # 有些文件可能以单个 Feature 而不是 FeatureCollection 保存
            try:
                with open(path, 'r', encoding='utf-8') as f:
                    txt = f.read().strip()
                    obj = json.loads(txt)
            except Exception:
                continue
        # 规范化为 features 列表
        features = []
        if isinstance(obj, dict) and obj.get('type') == 'FeatureCollection':
            features = obj.get('features', [])
        elif isinstance(obj, dict) and obj.get('type') == 'Feature':
            features = [obj]
        elif isinstance(obj, list):
            features = obj
        else:
            # 非标准格式，跳过
            continue

        for feat in features:
            geom = feat.get('geometry') or {}
            gtype = geom.get('type')
            coords = geom.get('coordinates')
            if not coords:
                continue
            polys = []
            if gtype == 'Polygon':
                # coords: [ [ring1], [ring2], ... ]
                # convert to list of rings
                poly = []
                for ring in coords:
                    poly.append([(float(p[0]), float(p[1])) for p in ring])
                polys.append(poly)
            elif gtype == 'MultiPolygon':
                # coords: [ [ [ring1], ... ], [ [ring1], ... ] ]
                for poly_coords in coords:
                    poly = []
                    for ring in poly_coords:
                        poly.append([(float(p[0]), float(p[1])) for p in ring])
                    polys.append(poly)
            else:
                # 不支持的类型
                continue

            # derive a friendly name from filename or properties
            name = None
            props = feat.get('properties') or {}
            # 尝试使用乡镇字段
            for key in ['name', 'NAME', '\u4e61', '乡', '镇', 'street', 'town']:
                if props.get(key):
                    name = props.get(key)
                    break
            if not name:
                # 从文件名剥离前缀geo_和后缀.json
                try:
                    name = os.path.splitext(fname)[0].replace('geo_', '')
                except Exception:
                    name = os.path.splitext(fname)[0]

            regions.append({'name': name, 'polygons': polys})
    return regions


def point_in_ring(lon, lat, ring):
    """射线法判断点是否在环内（ring 为 [(lon,lat), ...]）"""
    inside = False
    n = len(ring)
    if n == 0:
        return False
    j = n - 1
    for i in range(n):
        xi, yi = ring[i]
        xj, yj = ring[j]
        intersect = ((yi > lat) != (yj > lat)) and (lon < (xj - xi) * (lat - yi) / ((yj - yi) if (yj - yi) != 0 else 1e-12) + xi)
        if intersect:
            inside = not inside
        j = i
    return inside


def point_in_polygon(lon, lat, polygon):
    """polygon: [ring0_outer, ring1_hole, ...]，第一个为外环，后续为洞。"""
    if not polygon or not polygon[0]:
        return False
    if not point_in_ring(lon, lat, polygon[0]):
        return False
    # 确保不在洞内
    for k in range(1, len(polygon)):
        if point_in_ring(lon, lat, polygon[k]):
            return False
    return True


def find_region_for_coord(lon, lat, regions):
    """返回匹配的 region 名称或 None"""
    for r in regions:
        for poly in r.get('polygons', []):
            if point_in_polygon(lon, lat, poly):
                return r.get('name')
    return None

# ---------- 新增：区域数据缓存优化（整合自server2.py） ----------

def load_regions_cache():
    """加载并缓存区域数据"""
    global regions_cache
    if regions_cache is None:
        geo_dir = os.path.join(os.path.dirname(__file__), 'Geo')
        regions_cache = load_regions_from_geo(geo_dir)
        print(f"✅ 已缓存 {len(regions_cache)} 个区域数据")
    return regions_cache

# ---------- 时间预警接口（整合自server2.py，标记为已废弃） ----------

@app.route('/api/time-warning', methods=['POST'])
def get_time_warning_data():
    """获取时间预警数据 - 已废弃，由前端直接读取data.csv"""
    return jsonify({
        'success': False,
        'error': '此接口已废弃，请使用前端直接读取data.csv文件'
    }), 410  # 410 Gone 表示资源已永久移除

@app.route('/api/time-warning-test', methods=['GET'])
def test_time_warning_performance():
    """测试时间预警性能 - 已废弃"""
    return jsonify({
        'success': False,
        'error': '此接口已废弃，时间预警功能已移至前端'
    }), 410

# ---------- 地图生成与交互查询（整合自test.py） ----------

def generate_interactive_map(start_date, end_date, output_html='environmental_analysis.html'):
    """生成交互式地图HTML（整合自test.py的地图功能）"""
    try:
        import geemap
        
        print("\n🗺️  开始生成交互式地图...")
        
        # 加载研究区
        roi = ee.FeatureCollection('projects/mytest-475014/assets/hh')
        roi_geom = roi.geometry()
        
        # 获取中心点
        centroid = roi_geom.centroid()
        coords = centroid.getInfo()['coordinates']
        center_lon, center_lat = coords[0], coords[1]
        print(f"   📍 研究区中心: {center_lon:.4f}, {center_lat:.4f}")
        
        # 创建地图
        Map = geemap.Map()
        Map.centerObject(roi, 10)
        Map.addLayer(roi, {'color': 'white'}, '研究区边界')
        
        # 计算各项指数（使用server.py现有的逻辑）
        print("   ✓ 计算NDVI...")
        l8_col = (ee.ImageCollection('LANDSAT/LC08/C02/T1_L2')
                  .filterBounds(roi_geom)
                  .filterDate(start_date, end_date)
                  .filter(ee.Filter.lt('CLOUD_COVER', 20)))
        if l8_col.size().gt(0).getInfo():
            l8 = l8_col.median().clip(roi_geom)
            ndvi = l8.normalizedDifference(['SR_B5', 'SR_B4']).rename('NDVI')
        else:
            ndvi = ee.Image.constant(0.0).clip(roi_geom).rename('NDVI')
        
        print("   ✓ 计算盐度指数...")
        s2_col = (ee.ImageCollection('COPERNICUS/S2_SR_HARMONIZED')
                  .filterBounds(roi_geom)
                  .filterDate(start_date, end_date)
                  .filter(ee.Filter.lt('CLOUDY_PIXEL_PERCENTAGE', 100)))
        if s2_col.size().gt(0).getInfo():
            s2 = s2_col.median().clip(roi_geom)
            salinity = s2.expression('(B11 - B8) / (B11 + B8)', {
                'B11': s2.select('B11'), 'B8': s2.select('B8')
            }).rename('Salinity')
        else:
            salinity = ee.Image.constant(0.0).clip(roi_geom).rename('Salinity')
        
        print("   ✓ 计算温度...")
        temp_col = (ee.ImageCollection('LANDSAT/LC08/C02/T1_L2')
                    .filterBounds(roi_geom)
                    .filterDate(start_date, end_date)
                    .filter(ee.Filter.lt('CLOUD_COVER', 20)))
        if temp_col.size().gt(0).getInfo():
            def calc_temp(img):
                thermal = img.select('ST_B10')
                temperature = thermal.multiply(0.00341802).add(149.0).subtract(273.15)
                return temperature.rename('Temperature')
            temperature = temp_col.map(calc_temp).mean().clip(roi_geom)
        else:
            temperature = ee.Image.constant(15).clip(roi_geom).rename('Temperature')
        
        print("   ✓ 计算降水...")
        chirps = (ee.ImageCollection('UCSB-CHG/CHIRPS/DAILY')
                  .filterBounds(roi_geom)
                  .filterDate(start_date, end_date)
                  .sum()
                  .clip(roi_geom)
                  .rename('Precipitation'))
        
        # 添加图层
        Map.addLayer(ndvi, {'min': -0.2, 'max': 0.8, 'palette': ['red', 'yellow', 'green']}, 'NDVI')
        Map.addLayer(salinity, {'min': -0.5, 'max': 0.5, 'palette': ['blue', 'white', 'brown']}, '盐度指数')
        Map.addLayer(temperature, {'min': -10, 'max': 45, 'palette': ['darkblue', 'blue', 'cyan', 'green', 'yellow', 'orange', 'red']}, '温度(°C)')
        Map.addLayer(chirps, {'min': 0, 'max': 2000, 'palette': ['white', 'blue', 'green', 'yellow', 'red']}, '降水量(mm)')
        
        # 保存地图
        Map.addLayerControl()
        Map.to_html(output_html)
        print(f"   ✅ 地图已保存: {output_html}")
        
        return output_html, center_lat, center_lon
        
    except Exception as e:
        print(f"   ❌ 生成地图失败: {e}")
        traceback.print_exc()
        return None, None, None

@app.route('/api/generate-map', methods=['POST'])
def generate_map_endpoint():
    """生成交互式地图的API端点"""
    try:
        data = request.json or {}
        start_date = data.get('startDate', '2023-01-01')
        end_date = data.get('endDate', '2023-12-31')
        
        if not initialize_gee_once():
            return jsonify({'success': False, 'error': 'GEE初始化失败'}), 500
        
        output_html, center_lat, center_lon = generate_interactive_map(start_date, end_date)
        
        if output_html:
            return jsonify({
                'success': True,
                'mapFile': output_html,
                'center': {'lat': center_lat, 'lon': center_lon},
                'timestamp': datetime.now().isoformat()
            })
        else:
            return jsonify({'success': False, 'error': '地图生成失败'}), 500
            
    except Exception as e:
        return jsonify({'success': False, 'error': str(e)}), 500

if __name__ == '__main__':
    print("🚀 启动环境数据API服务器...")
    
    # 预加载区域数据缓存（整合自server2.py）
    print("\n🔄 预加载区域数据缓存...")
    load_regions_cache()
    
    print("📊 访问 http://localhost:5000/api/data 获取数据")
    print("🔄 访问 http://localhost:5000/api/trigger-analysis 手动触发分析")
    print("⏰ 访问 http://localhost:5000/api/query-timerange 查询指定时间范围")
    print("📅 访问 http://localhost:5000/api/query-month 快速查询指定月份(从缓存)")
    print("💾 访问 http://localhost:5000/api/monthly-data 获取全部月度数据")
    print("⚠️  访问 http://localhost:5000/api/salinity-alert 盐碱预警数据")
    print("🗺️  访问 http://localhost:5000/api/generate-map 生成交互式地图")
    
    # 初始化GEE（服务器启动时初始化一次）
    print("\n🌍 初始化GEE连接...")
    initialize_gee_once()
    
    # 启动时自动运行GEE分析（在新线程中）
    print("\n⏳ 等待3秒后自动启动初始数据加载...")
    def delayed_analysis():
        import time
        time.sleep(3)  # 等待Flask服务器完全启动
        # 先加载近几年的月度数据
        print("\n🔄 开始加载近几年月度数据...")
        today = datetime.now().date()
        default_end = today.strftime('%Y-%m-%d')
        start_year = today.year - DEFAULT_YEARS + 1
        default_start = f"{start_year}-01-01"
        
        result = run_gee_query_sync(default_start, default_end, DEFAULT_NUM_SAMPLES)
        if result:
            print(f"✅ 初始数据加载完成，已缓存 {len(monthly_detailed_data['data'])} 条月度记录")
        else:
            print("⚠️  初始数据加载失败，将在首次查询时重试")
    
    analysis_thread = threading.Thread(target=delayed_analysis, daemon=True)
    analysis_thread.start()
    
    # 关闭自动重载，避免文件变更导致服务器重启和页面刷新
    app.run(debug=True, host='0.0.0.0', port=5000, use_reloader=False, threaded=True)