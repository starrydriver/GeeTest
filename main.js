// main.js
import { initMap as initLeafletMap, addMarkers, clearMarkers, addRegions, getColorByValue } from './map.js';
import { loadPredictionData, getPredictionForPoint, mergePredictionWithHistorical } from './prediction.js';

  // 入口：页面加载后初始化
  document.addEventListener('DOMContentLoaded', async function () {
    // 全局变量
    let map, markersLayer, myChart, regionChart;
    let currentDataType = 'ndvi';
    let currentMarkerSize = 5;
    let currentChartData = null; // 保存当前图表的数据源（全局或点位）
    let currentPoint = null; // 保存当前选中的点位
    let currentRegionChartData = null; // 保存当前地区图表的数据源
    let currentRegion = null; // 保存当前选中的区域
    let markersVisible = true; // 点位显示开关

    // 初始化主题（依据 localStorage 或系统偏好）
    const root = document.documentElement;
    const savedTheme = localStorage.getItem('theme');
    const prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    const isDark = savedTheme ? savedTheme === 'dark' : prefersDark;
    root.classList.toggle('dark', isDark);
    // 同步图标
    (function updateThemeIcon() {
      const btn = document.getElementById('themeToggle');
      if (!btn) return;
      const icon = btn.querySelector('i');
      if (!icon) return;
      if (root.classList.contains('dark')) {
        icon.classList.remove('fa-moon-o');
        icon.classList.add('fa-sun-o', 'text-yellow-500');
      } else {
        icon.classList.remove('fa-sun-o', 'text-yellow-500');
        icon.classList.add('fa-moon-o');
      }
    })();

    // 加载预测数据
    console.log('📥 开始加载预测数据...');
    await loadPredictionData().catch(err => {
      console.warn('⚠️ 预测数据加载失败，将仅显示历史数据', err);
    });  const API_URL = 'http://localhost:5000/api/data'; // ← 改成你的服务器公网IP或域名

fetch(API_URL)
  .then(response => {
    if (!response.ok) throw new Error('无法连接到后端API');
    return response.json();
  })
  .then(apiData => {
    console.log('收到后端数据:', apiData);
    // 兼容两种数据格式: {success: true, data: [...]} 或直接 {data: [...]}
    const raw = apiData.data || apiData;
    if (!raw || !Array.isArray(raw)) throw new Error('后端返回数据异常');
    console.log('解析后的数据点数:', raw.length);

    // 构建各项数据数组
    const labels = raw.map(p => p.name);
    const ndviData = raw.map(p => p.ndvi);
    const salinityData = raw.map(p => p.salinity);
    const temperatureData = raw.map(p => p.temperature);
    const precipitationData = raw.map(p => p.precipitation);
    
    // 处理地理坐标：如果坐标为[0,0]，则生成黄骅地区附近的随机坐标
    const baseLng = 117.1506, baseLat = 38.6145;
    const geoData = raw.map((p, idx) => {
      let coords = p.coordinates;
      // 如果坐标无效(为[0,0]或空)，则生成模拟坐标
      if (!coords || (coords[0] === 0 && coords[1] === 0)) {
        const angle = (idx / raw.length) * 2 * Math.PI;
        const radius = 0.05 + Math.random() * 0.05;
        coords = [
          baseLng + radius * Math.cos(angle),
          baseLat + radius * Math.sin(angle)
        ];
      }
      return {
        index: p.index,
        coordinates: coords,
        ndvi: p.ndvi,
        salinity: p.salinity,
        temperature: p.temperature,
        precipitation: p.precipitation,
        name: p.name
      };
    });

    initWithData({ labels, ndviData, salinityData, temperatureData, precipitationData, geoData });
  })
  .catch(err => {
    console.warn('后端API获取失败，使用示例数据：', err);
    const sample = getSampleData();
    initWithData(sample);
  });

  function initWithData({ labels, ndviData, salinityData, temperatureData, precipitationData, geoData }) {
    // 更新统计卡片
    updateStatsCards(geoData, ndviData, temperatureData, precipitationData);

    // 从后端获取月度数据，用于图表展示
    fetchMonthlyDataForChart().then(monthlyChartData => {
      // 保存到全局变量
      currentChartData = monthlyChartData;
      
      // 初始化地图并添加数据点（传入月度数据以支持点击联动）
      initMap(geoData, monthlyChartData);
      
      // 初始化图例
      updateLegend('ndvi');
      
      // 初始化图表（默认显示所有点的月度平均）
      myChart = createChart('line', document.getElementById('myChart').getContext('2d'), monthlyChartData);

      // 绑定交互事件，传入月度数据
      bindEventListeners({ geoData, labels, ndviData, salinityData, temperatureData, precipitationData, monthlyChartData });
    }).catch(err => {
      console.warn('无法获取月度数据，使用点位数据作为图表：', err);
      // 降级：使用点位数据
      const fallbackData = {
        labels,
        ndviData,
        salinityData,
        temperatureData,
        precipitationData
      };
      currentChartData = fallbackData;
      
      // 初始化地图（无月度数据）
      initMap(geoData, null);
      
      // 初始化图例
      updateLegend('ndvi');
      
      myChart = createChart('line', document.getElementById('myChart').getContext('2d'), fallbackData);
      bindEventListeners({ geoData, labels, ndviData, salinityData, temperatureData, precipitationData, monthlyChartData: null });
    });
  }

  // 加载并准备数据的函数
  async function loadAndPrepareData(csvPath) {
    return new Promise((resolve, reject) => {
      Papa.parse(csvPath, {
        header: true,
        download: true,
        complete: function (results) {
          let data = (results && results.data) ? results.data.filter(Boolean) : [];

          if (!data.length) return reject(new Error('CSV 内容为空或解析失败'));

          // 如果 CSV 过大，做采样（可调）
          const sampleRate = 12; // 每12行取1行
          const sampledData = data.filter((_, index) => index % sampleRate === 0);
          data = sampledData;

          // 标签与指标数组
          const labels = Array.from({ length: data.length }, (_, i) => `点${i * sampleRate + 1}`);
          const ndviData = data.map(row => parseFloat(row.NDVI) || 0);
          const salinityData = data.map(row => parseFloat(row.Salinity) || 0);
          const temperatureData = data.map(row => parseFloat(row.Temperature) || 0);
          const precipitationData = data.map(row => parseFloat(row.Precipitation) || 0);

          // 解析地理坐标
          const geoData = data.map((row, index) => {
            try {
              const geo = JSON.parse(row['.geo']);
              return {
                index,
                coordinates: geo.coordinates,
                ndvi: ndviData[index],
                salinity: salinityData[index],
                temperature: temperatureData[index],
                precipitation: precipitationData[index],
                name: labels[index]
              };
            } catch (e) {
              return null;
            }
          }).filter(Boolean);

          resolve({ labels, ndviData, salinityData, temperatureData, precipitationData, geoData });
        },
        error: function (err) {
          reject(err);
        }
      });
    });
  }

  // 从后端获取月度数据并聚合为图表格式
  async function fetchMonthlyDataForChart() {
    try {
      const response = await fetch('http://localhost:5000/api/monthly-data');
      if (!response.ok) throw new Error('无法获取月度数据');
      
      const result = await response.json();
      if (!result.success || !result.data) throw new Error('月度数据格式错误');
      
      const monthlyData = result.data; // 每条记录包含 {month, coordinates, ndvi, salinity, temperature, precipitation, ...}
      
      // 按月份分组，计算所有点的平均值
      const monthlyMap = {};
      monthlyData.forEach(item => {
        const month = item.month;
        if (!monthlyMap[month]) {
          monthlyMap[month] = {
            ndvi: [],
            salinity: [],
            temperature: [],
            precipitation: []
          };
        }
        monthlyMap[month].ndvi.push(item.ndvi);
        monthlyMap[month].salinity.push(item.salinity);
        monthlyMap[month].temperature.push(item.temperature);
        monthlyMap[month].precipitation.push(item.precipitation);
      });
      
      // 排序月份并计算平均值
      const sortedMonths = Object.keys(monthlyMap).sort();
      const labels = sortedMonths;
      const ndviData = sortedMonths.map(m => {
        const arr = monthlyMap[m].ndvi;
        return arr.reduce((a, b) => a + b, 0) / arr.length;
      });
      const salinityData = sortedMonths.map(m => {
        const arr = monthlyMap[m].salinity;
        return arr.reduce((a, b) => a + b, 0) / arr.length;
      });
      const temperatureData = sortedMonths.map(m => {
        const arr = monthlyMap[m].temperature;
        return arr.reduce((a, b) => a + b, 0) / arr.length;
      });
      const precipitationData = sortedMonths.map(m => {
        const arr = monthlyMap[m].precipitation;
        return arr.reduce((a, b) => a + b, 0) / arr.length;
      });
      
      // 同时保存原始数据，用于点击点位后查询
      return {
        labels,
        ndviData,
        salinityData,
        temperatureData,
        precipitationData,
        rawMonthlyData: monthlyData // 保存原始数据
      };
    } catch (error) {
      console.error('获取月度数据失败:', error);
      throw error;
    }
  }

  // 如果 CSV 无法加载，使用内置小样本数据保证页面可运行
  function getSampleData() {
    const labels = ['11月','12月','1月','2月','3月','4月','5月','6月','7月','8月','9月','10月'];
    const ndviData = [0.58,0.56,0.52,0.50,0.48,0.46,0.44,0.42,0.45,0.48,0.52,0.50];
    const salinityData = [0.6,0.58,0.57,0.55,0.56,0.57,0.58,0.59,0.60,0.62,0.64,0.63];
    const temperatureData = [16,15,14,13,14,15,18,20,22,23,21,19];
    const precipitationData = [20,25,18,22,28,30,35,40,45,50,48,42];

    // 生成若干示例点位（分布在黄骅附近）
    const baseLng = 117.15, baseLat = 38.61;
    const geoData = labels.map((l, i) => ({
      index: i,
      coordinates: [baseLng + (i - 6) * 0.02, baseLat + (i - 6) * 0.01],
      ndvi: ndviData[i],
      salinity: salinityData[i],
      temperature: temperatureData[i],
      precipitation: precipitationData[i],
      name: `点${i+1}`
    }));

    return { labels, ndviData, salinityData, temperatureData, precipitationData, geoData };
  }

  // 初始化地图
  function initMap(geoData, monthlyChartData = null) {
    map = initLeafletMap({
      containerId: 'map',
      center: [38.6145, 117.1506],
      zoom: 12,
      onBlankClick: () => hideInfoPanel()
    });

    markersLayer = addMarkers(map, geoData, {
      dataType: currentDataType,
      markerSize: currentMarkerSize,
      onPointClick: (point) => {
        showPointInfo(point);
        if (monthlyChartData && monthlyChartData.rawMonthlyData) {
          updateChartForPoint(point, monthlyChartData);
        }
      }
    });

    // 行政区图层
    addRegions(map);

    // 监听区域点击事件
    window.addEventListener('region-click', (e) => {
      try {
        const detail = e.detail || {};
        const regionName = detail.name;
        if (monthlyChartData && monthlyChartData.rawMonthlyData && regionName) {
          updateRegionChart(regionName, monthlyChartData);
        }
      } catch (err) {
        console.warn('区域点击处理失败:', err);
      }
    });
  }

  // 更新点位图层（委托 map.js）
  function updateMapMarkers(geoData, dataType, markerSize, monthlyChartData = null) {
    if (markersLayer) clearMarkers(markersLayer);
    if (!markersVisible) return;
    markersLayer = addMarkers(map, geoData, {
      dataType,
      markerSize,
      onPointClick: (point) => {
        showPointInfo(point);
        if (monthlyChartData && monthlyChartData.rawMonthlyData) {
          updateChartForPoint(point, monthlyChartData);
        }
      }
    });
  }

  // 显示点位信息
  function showPointInfo(point) {
    const infoPanel = document.getElementById('infoPanel');
    if (!infoPanel) return;

    document.getElementById('pointName').textContent = point.name || '';
    document.getElementById('ndviValue').textContent = (point.ndvi || 0).toFixed(4);
    document.getElementById('salinityValue').textContent = (point.salinity || 0).toFixed(4);
    document.getElementById('temperatureValue').textContent = (point.temperature || 0).toFixed(2);
    document.getElementById('precipitationValue').textContent = (point.precipitation || 0).toFixed(2);

    infoPanel.style.display = 'block';
    setTimeout(() => {
      infoPanel.classList.remove('opacity-0', 'translate-y-[-20px]');
      infoPanel.classList.add('opacity-100', 'translate-y-0');
    }, 10);
  }

  function hideInfoPanel() {
    const infoPanel = document.getElementById('infoPanel');
    if (!infoPanel) return;
    infoPanel.classList.remove('opacity-100', 'translate-y-0');
    infoPanel.classList.add('opacity-0', 'translate-y-[-20px]');
    setTimeout(() => {
      infoPanel.style.display = 'none';
    }, 300);
  }

  // 更新地图图例
  function updateLegend(dataType) {
    const legendEl = document.querySelector('.legend');
    if (!legendEl) return;
    
    const legendConfig = {
      ndvi: {
        title: '图例 (NDVI)',
        items: [
          { color: 'bg-red-500', label: '< 0.2 (低植被覆盖)' },
          { color: 'bg-orange-500', label: '0.2-0.4 (中低)' },
          { color: 'bg-yellow-500', label: '0.4-0.6 (中等)' },
          { color: 'bg-green-500', label: '0.6-0.8 (良好)' },
          { color: 'bg-green-700', label: '> 0.8 (优秀)' }
        ]
      },
      salinity: {
        title: '图例 (盐度)',
        items: [
          { color: 'bg-blue-500', label: '< 0.2 (低盐度)' },
          { color: 'bg-indigo-700', label: '0.2-0.4 (中低)' },
          { color: 'bg-purple-600', label: '0.4-0.6 (中等)' },
          { color: 'bg-purple-700', label: '0.6-0.8 (中高)' },
          { color: 'bg-purple-800', label: '> 0.8 (高盐度)' }
        ]
      },
      temperature: {
        title: '图例 (温度)',
        items: [
          { color: 'bg-blue-900', label: '< -10°C (极寒)' },
          { color: 'bg-blue-500', label: '-10~0°C (冰点以下)' },
          { color: 'bg-sky-400', label: '0~10°C (寒冷)' },
          { color: 'bg-green-500', label: '10~20°C (凉爽)' },
          { color: 'bg-yellow-500', label: '20~30°C (温暖)' },
          { color: 'bg-orange-600', label: '30~40°C (炎热)' },
          { color: 'bg-red-500', label: '> 40°C (酷热)' }
        ]
      },
      precipitation: {
        title: '图例 (降水)',
        items: [
          { color: 'bg-blue-100', label: '< 50mm (少雨)' },
          { color: 'bg-blue-300', label: '50-100mm (中雨)' },
          { color: 'bg-blue-500', label: '100-150mm (多雨)' },
          { color: 'bg-blue-700', label: '> 150mm (暴雨)' }
        ]
      }
    };
    
    const config = legendConfig[dataType] || legendConfig.ndvi;
    
    legendEl.innerHTML = `
      <h4 class="text-sm font-medium mb-2">${config.title}</h4>
      <div class="space-y-2 text-xs">
        ${config.items.map(item => `
          <div class="flex items-center space-x-2">
            <div class="w-3 h-3 rounded-full ${item.color}"></div>
            <span>${item.label}</span>
          </div>
        `).join('')}
      </div>
    `;
  }

  // 更新统计卡片（更清晰的逻辑）
  function updateStatsCards(data, ndviData, temperatureData, precipitationData) {
    const avgNDVI = (ndviData.reduce((a, b) => a + b, 0) / Math.max(ndviData.length, 1)) || 0;
    const avgTemp = (temperatureData.reduce((a, b) => a + b, 0) / Math.max(temperatureData.length, 1)) || 0;
    const avgPrecip = (precipitationData.reduce((a, b) => a + b, 0) / Math.max(precipitationData.length, 1)) || 0;

    document.getElementById('totalPoints').textContent = data.length.toLocaleString();
    document.getElementById('avgNDVI').textContent = avgNDVI.toFixed(4);
    document.getElementById('avgTemp').textContent = avgTemp.toFixed(2) + '°C';
    document.getElementById('avgPrecip').textContent = avgPrecip.toFixed(2) + 'mm';

    // 数字动画（可选）
    animateValue('totalPoints', 0, data.length, 800);
    animateValue('avgNDVI', 0, avgNDVI, 800, 4);
    animateValue('avgTemp', 0, avgTemp, 800, 2, '°C');
    animateValue('avgPrecip', 0, avgPrecip, 800, 2, 'mm');
  }

  function animateValue(id, start, end, duration, decimals = 0, suffix = '') {
    const element = document.getElementById(id);
    if (!element) return;
    let startTime = null;
    function step(ts) {
      if (!startTime) startTime = ts;
      const progress = Math.min((ts - startTime) / duration, 1);
      const value = start + progress * (end - start);
      element.textContent = (typeof end === 'number') ? value.toFixed(decimals) + suffix : value;
      if (progress < 1) window.requestAnimationFrame(step);
    }
    window.requestAnimationFrame(step);
  }

  // 更新图表显示指定点位的月度时间序列（包含预测数据）
  function updateChartForPoint(point, monthlyChartData) {
    if (!monthlyChartData || !monthlyChartData.rawMonthlyData) return;
    
    // 找到该点的坐标（允许小误差）
    const targetLng = point.coordinates[0];
    const targetLat = point.coordinates[1];
    const tolerance = 0.0001; // 坐标容差
    
    // 筛选出该点的所有月度数据
    const pointData = monthlyChartData.rawMonthlyData.filter(item => {
      const lng = item.coordinates[0];
      const lat = item.coordinates[1];
      return Math.abs(lng - targetLng) < tolerance && Math.abs(lat - targetLat) < tolerance;
    });
    
    if (pointData.length === 0) {
      console.warn('未找到该点的月度数据');
      return;
    }
    
    // 按月份排序
    pointData.sort((a, b) => a.month.localeCompare(b.month));
    
    // 构建历史数据
    const labels = pointData.map(d => d.month);
    const ndviData = pointData.map(d => d.ndvi);
    const salinityData = pointData.map(d => d.salinity);
    const temperatureData = pointData.map(d => d.temperature);
    const precipitationData = pointData.map(d => d.precipitation);
    
    const historicalData = {
      labels,
      ndviData,
      salinityData,
      temperatureData,
      precipitationData
    };
    
    // 尝试加载预测数据并合并
    const predictions = getPredictionForPoint(targetLng, targetLat);
    let finalData;
    
    if (predictions && predictions.length > 0) {
      console.log(`📈 找到 ${predictions.length} 条预测数据，正在合并...`);
      finalData = mergePredictionWithHistorical(historicalData, predictions);
    } else {
      console.log('ℹ️ 该点无预测数据，仅显示历史数据');
      finalData = historicalData;
    }
    
    // 保存当前点位和数据到全局变量
    currentPoint = point;
    currentChartData = finalData;
    
    // 销毁旧图表并创建新图表
    if (myChart) myChart.destroy();
    const currentType = document.querySelector('.chartToggle.bg-primary\\/10')?.getAttribute('data-chart') || 'line';
    myChart = createChart(currentType, document.getElementById('myChart').getContext('2d'), currentChartData);
    
    console.log(`✅ 已更新图表为 ${point.name} 的数据（历史: ${labels.length}个月, 预测: ${predictions.length}个月）`);
  }

  // 更新地区图表：按区域名称过滤月度数据并计算平均值
  function updateRegionChart(regionName, monthlyChartData) {
    if (!monthlyChartData || !monthlyChartData.rawMonthlyData) {
      console.warn('无月度数据，无法更新地区图表');
      return;
    }

    console.log(`📊 开始更新地区图表，区域名称: "${regionName}"`);
    console.log(`📊 总数据点数: ${monthlyChartData.rawMonthlyData.length}`);

    // 筛选该区域内的所有数据点
    const regionData = monthlyChartData.rawMonthlyData.filter(item => item.region === regionName);

    console.log(`📊 区域"${regionName}"匹配到 ${regionData.length} 个数据点`);
    
    // 如果没有数据，显示所有可用的区域名称供调试
    if (regionData.length === 0) {
      const uniqueRegions = [...new Set(monthlyChartData.rawMonthlyData.map(item => item.region).filter(Boolean))];
      console.warn(`可用的区域名称列表:`, uniqueRegions);
      showToast(`区域"${regionName}"内无数据点`, 'warning');
      return;
    }

    // 按月份分组计算平均值
    const monthMap = new Map();
    regionData.forEach(item => {
      const month = item.month;
      if (!monthMap.has(month)) {
        monthMap.set(month, { ndvi: [], salinity: [], temperature: [], precipitation: [] });
      }
      const group = monthMap.get(month);
      if (item.ndvi != null && item.ndvi !== -999) group.ndvi.push(item.ndvi);
      if (item.salinity != null) group.salinity.push(item.salinity);
      if (item.temperature != null && item.temperature !== 999) group.temperature.push(item.temperature);
      if (item.precipitation != null) group.precipitation.push(item.precipitation);
    });

    // 排序月份并计算平均值
    const labels = Array.from(monthMap.keys()).sort();
    const ndviData = labels.map(m => {
      const arr = monthMap.get(m).ndvi;
      return arr.length > 0 ? arr.reduce((a, b) => a + b, 0) / arr.length : null;
    });
    const salinityData = labels.map(m => {
      const arr = monthMap.get(m).salinity;
      return arr.length > 0 ? arr.reduce((a, b) => a + b, 0) / arr.length : null;
    });
    const temperatureData = labels.map(m => {
      const arr = monthMap.get(m).temperature;
      return arr.length > 0 ? arr.reduce((a, b) => a + b, 0) / arr.length : null;
    });
    const precipitationData = labels.map(m => {
      const arr = monthMap.get(m).precipitation;
      return arr.length > 0 ? arr.reduce((a, b) => a + b, 0) / arr.length : null;
    });

    const regionChartData = {
      labels,
      ndviData,
      salinityData,
      temperatureData,
      precipitationData
    };

    // 保存当前区域和数据
    currentRegion = regionName;
    currentRegionChartData = regionChartData;

    // 销毁旧图表并创建新图表
    if (regionChart) regionChart.destroy();
    const currentType = document.querySelector('.regionChartToggle.bg-primary\\/10')?.getAttribute('data-chart') || 'line';
    regionChart = createChart(currentType, document.getElementById('regionChart').getContext('2d'), currentRegionChartData, 'regionChartjs-tooltip');

    console.log(`✅ 已更新地区图表为 ${regionName} 的数据（${labels.length}个月, ${regionData.length}个数据点）`);
    showToast(`已加载区域"${regionName}"数据`, 'success');
  }

  // 绑定事件监听器(集中管理)
  function bindEventListeners({ geoData, labels, ndviData, salinityData, temperatureData, precipitationData, monthlyChartData }) {
    // 保存初始数据用于重置
    const initialData = {
      geoData: [...geoData],
      labels: [...labels],
      ndviData: [...ndviData],
      salinityData: [...salinityData],
      temperatureData: [...temperatureData],
      precipitationData: [...precipitationData],
      monthlyChartData: monthlyChartData // 保存月度数据引用
    };
    
    // 顶部类型按钮
    const btnNDVI = document.getElementById('type-ndvi');
    const btnSal = document.getElementById('type-salinity');
    const btnPrecip = document.getElementById('type-precipitation');
    const btnCli = document.getElementById('type-climate');
    
    function updateTypeButton(activeBtn, type) {
      // 移除所有按钮的激活状态
      [btnNDVI, btnSal, btnPrecip, btnCli].forEach(btn => {
        if (btn) {
          btn.classList.remove('bg-primary', 'text-white');
          btn.classList.add('hover:bg-gray-100');
        }
      });
      // 激活当前按钮
      if (activeBtn) {
        activeBtn.classList.add('bg-primary', 'text-white');
        activeBtn.classList.remove('hover:bg-gray-100');
      }
      // 更新数据类型和地图
      currentDataType = type;
      updateMapMarkers(geoData, currentDataType, currentMarkerSize, initialData.monthlyChartData);
      updateLegend(type);
    }
    
    if (btnNDVI) btnNDVI.addEventListener('click', function() { updateTypeButton(this, 'ndvi'); });
    if (btnSal) btnSal.addEventListener('click', function() { updateTypeButton(this, 'salinity'); });
    if (btnPrecip) btnPrecip.addEventListener('click', function() { updateTypeButton(this, 'precipitation'); });
    if (btnCli) btnCli.addEventListener('click', function() { updateTypeButton(this, 'temperature'); });

    // 时间与地区控件
    const timePicker = document.getElementById('timePicker');
    const regionSelect = document.getElementById('regionSelect');
    
    // 地区选择器改为操作选择器 - 重置功能
    if (regionSelect) {
      regionSelect.addEventListener('change', async function() {
        const action = this.value;
        
        if (action === 'reset') {
          console.log('🔄 重置为初始数据');
          
          // 重置为初始数据
          geoData = [...initialData.geoData];
          
          // 重置地图视图与类型
          if (map) map.setView([38.6145, 117.1506], 12);
          currentDataType = 'ndvi';
          currentMarkerSize = 5;
          
          // 更新地图和统计（传入月度数据）
          updateMapMarkers(geoData, currentDataType, currentMarkerSize, initialData.monthlyChartData || null);
          updateStatsCards(geoData, initialData.ndviData, initialData.temperatureData, initialData.precipitationData);
          updateLegend('ndvi');
          
          // 同步按钮UI状态
          const btnNDVI = document.getElementById('type-ndvi');
          if (btnNDVI) {
            // 触发一次按钮样式更新
            document.querySelectorAll('#type-ndvi, #type-salinity, #type-precipitation, #type-climate').forEach(btn => {
              btn.classList.remove('bg-primary', 'text-white');
              btn.classList.add('hover:bg-gray-100');
            });
            btnNDVI.classList.add('bg-primary', 'text-white');
            btnNDVI.classList.remove('hover:bg-gray-100');
          }
          
          // 重新创建图表
          if (myChart) myChart.destroy();
          
          // 重置为月度平均数据（清空当前点位）
          currentPoint = null;
          if (initialData.monthlyChartData) {
            currentChartData = initialData.monthlyChartData;
            myChart = createChart('line', document.getElementById('myChart').getContext('2d'), currentChartData);
          } else {
            currentChartData = {
              labels: initialData.labels,
              ndviData: initialData.ndviData,
              salinityData: initialData.salinityData,
              temperatureData: initialData.temperatureData,
              precipitationData: initialData.precipitationData
            };
            myChart = createChart('line', document.getElementById('myChart').getContext('2d'), currentChartData);
          }
          
          // 清空时间选择器
          if (timePicker) timePicker.value = '';
          
          // 重置下拉框
          this.value = '';
          
          showSuccessMessage('已重置为初始数据');
        }
      });
    }
    
    // 时间选择器变化时，从内存中读取数据（不重新调用GEE）
    if (timePicker) {
      timePicker.addEventListener('change', async function() {
        const selectedMonth = this.value; // 格式: YYYY-MM
        if (!selectedMonth) return;
        
        console.log(`🔍 用户选择时间: ${selectedMonth}`);
        
        // 限制查询范围（Landsat 8从2013年开始）
        const [year, month] = selectedMonth.split('-');
        if (parseInt(year) < 2013) {
          showErrorMessage('数据仅支持2013年之后的时间段');
          this.value = '';
          return;
        }
        
        // 限制不能超过2025年（数据范围限制）
        if (parseInt(year) > 2025) {
          showErrorMessage('数据仅支持到2025年');
          this.value = '';
          return;
        }
        
        console.log(`📅 查询月份: ${selectedMonth}`);
        
        // 显示加载提示
        showLoadingIndicator(`正在加载 ${year}年${month}月 的数据...`);
        
        try {
          // 调用快速查询接口（从内存读取）
          const response = await fetch('http://localhost:5000/api/query-month', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              month: selectedMonth
            })
          });
          
          if (!response.ok) {
            throw new Error(`查询失败: ${response.status}`);
          }
          
          const result = await response.json();
          
          if (result.success) {
            console.log(`✅ 查询成功，获得 ${result.data.length} 个数据点`);
            
            // 转换数据格式（用于地图和统计）
            const raw = result.data;
            const labels = raw.map(p => p.name);
            const ndviData = raw.map(p => p.ndvi);
            const salinityData = raw.map(p => p.salinity);
            const temperatureData = raw.map(p => p.temperature);
            const precipitationData = raw.map(p => p.precipitation);
            
            const baseLng = 117.1506, baseLat = 38.6145;
            const newGeoData = raw.map((p, idx) => ({
              index: p.index,
              coordinates: p.coordinates || [baseLng + (idx - 250) * 0.0002, baseLat + (idx - 250) * 0.0001],
              ndvi: p.ndvi,
              salinity: p.salinity,
              temperature: p.temperature,
              precipitation: p.precipitation,
              name: p.name
            }));
            
            // 更新地图与统计（传入月度数据以支持点击后按时间显示）
            updateMapMarkers(newGeoData, currentDataType, currentMarkerSize, initialData.monthlyChartData || null);
            updateStatsCards(newGeoData, ndviData, temperatureData, precipitationData);
            
            // 图表保持“随时间变化”的逻辑：
            if (initialData.monthlyChartData) {
              if (currentPoint) {
                // 已选中点位：仍显示该点的时间序列
                updateChartForPoint(currentPoint, initialData.monthlyChartData);
              } else {
                // 未选点：显示全局月度平均
                if (myChart) myChart.destroy();
                currentChartData = initialData.monthlyChartData;
                myChart = createChart('line', document.getElementById('myChart').getContext('2d'), currentChartData);
              }
            } else {
              // 无月度数据缓存：不改变当前图表，避免退化为“按点位”
              console.warn('未缓存月度数据，保留当前图表数据源');
            }
            
            // 更新全局地图数据
            geoData = newGeoData;
            
            hideLoadingIndicator();
            showSuccessMessage(`已加载 ${year}年${month}月 数据`);
          } else {
            throw new Error(result.error || '查询失败');
          }
          
        } catch (error) {
          console.error('❌ 月份查询失败:', error);
          hideLoadingIndicator();
          showErrorMessage(`查询失败: ${error.message}。数据可能尚未缓存。`);
        }
      });
    }
    
    if (regionSelect) regionSelect.addEventListener('change', () => { /* 可在此实现按区域筛选 */ });

    // 重置视图
    const resetBtn = document.getElementById('resetView');
    if (resetBtn) resetBtn.addEventListener('click', function () {
      map.setView([38.6145, 117.1506], 12);
      currentDataType = 'ndvi';
      currentMarkerSize = 5;
      updateMapMarkers(geoData, currentDataType, currentMarkerSize, monthlyChartData);
      updateLegend('ndvi');
      // 重置按钮状态
      updateTypeButton(btnNDVI, 'ndvi');
    });

    // 导出数据
    const exportTop = document.getElementById('exportDataTop');
    function doExport() {
      const headers = ['点位名称', 'NDVI', '盐度指数', '温度(°C)', '降水量(mm)'];
      const csvRows = [headers.join(',')];
      geoData.forEach(point => {
        csvRows.push([point.name, (point.ndvi||0).toFixed(4), (point.salinity||0).toFixed(4), (point.temperature||0).toFixed(2), (point.precipitation||0).toFixed(2)].join(','));
      });
      const blob = new Blob(['\ufeff' + csvRows.join('\n')], { type: 'text/csv;charset=utf-8;' });
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = `黄骅地区环境数据_${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    }
    if (exportTop) exportTop.addEventListener('click', doExport);

    // 关闭信息面板
    const closeInfo = document.getElementById('closeInfo');
    if (closeInfo) closeInfo.addEventListener('click', hideInfoPanel);

    // 图表类型切换（数据指标）
    document.querySelectorAll('.chartToggle').forEach(button => {
      button.addEventListener('click', function () {
        const chartType = this.getAttribute('data-chart');

        document.querySelectorAll('.chartToggle').forEach(btn => {
          btn.classList.remove('bg-primary/10', 'text-primary');
          btn.classList.add('bg-gray-100', 'text-gray-500');
        });
        this.classList.remove('bg-gray-100', 'text-gray-500');
        this.classList.add('bg-primary/10', 'text-primary');

        // 使用当前保存的数据源重新创建图表（保持点位或全局状态）
        if (myChart) myChart.destroy();
        myChart = createChart(chartType, document.getElementById('myChart').getContext('2d'), currentChartData || { labels, ndviData, salinityData, temperatureData, precipitationData }, 'chartjs-tooltip');
      });
    });

    // 图表类型切换（地区数据）
    document.querySelectorAll('.regionChartToggle').forEach(button => {
      button.addEventListener('click', function () {
        const chartType = this.getAttribute('data-chart');

        document.querySelectorAll('.regionChartToggle').forEach(btn => {
          btn.classList.remove('bg-primary/10', 'text-primary');
          btn.classList.add('bg-gray-100', 'text-gray-500');
        });
        this.classList.remove('bg-gray-100', 'text-gray-500');
        this.classList.add('bg-primary/10', 'text-primary');

        // 使用当前保存的数据源重新创建地区图表
        if (currentRegionChartData) {
          if (regionChart) regionChart.destroy();
          regionChart = createChart(chartType, document.getElementById('regionChart').getContext('2d'), currentRegionChartData, 'regionChartjs-tooltip');
        }
      });
    });

    // 导出区域数据
    const exportRegionBtn = document.getElementById('exportRegionData');
    if (exportRegionBtn) {
      exportRegionBtn.addEventListener('click', function() {
        if (!initialData.monthlyChartData || !initialData.monthlyChartData.rawMonthlyData) {
          showToast('暂无月度数据可导出', 'warning');
          return;
        }

        const rawData = initialData.monthlyChartData.rawMonthlyData;
        
        // 按区域分组统计
        const regionMap = new Map();
        rawData.forEach(item => {
          const region = item.region || '未知区域';
          const month = item.month;
          const key = `${region}|${month}`;
          
          if (!regionMap.has(key)) {
            regionMap.set(key, {
              region,
              month,
              ndviValues: [],
              salinityValues: [],
              temperatureValues: [],
              precipitationValues: []
            });
          }
          
          const group = regionMap.get(key);
          if (item.ndvi != null && item.ndvi !== -999) group.ndviValues.push(item.ndvi);
          if (item.salinity != null) group.salinityValues.push(item.salinity);
          if (item.temperature != null && item.temperature !== 999) group.temperatureValues.push(item.temperature);
          if (item.precipitation != null) group.precipitationValues.push(item.precipitation);
        });

        // 构建CSV数据：区域、月份、NDVI均值、盐度均值、温度均值、降水均值
        const headers = ['区域', '月份', 'NDVI均值', '盐度均值', '降水均值(mm)', '数据点数'];
        const csvRows = [headers.join(',')];
        
        // 排序：先按区域，再按月份
        const sortedEntries = Array.from(regionMap.entries()).sort((a, b) => {
          const [keyA] = a;
          const [keyB] = b;
          const [regionA, monthA] = keyA.split('|');
          const [regionB, monthB] = keyB.split('|');
          
          if (regionA !== regionB) return regionA.localeCompare(regionB);
          return monthA.localeCompare(monthB);
        });

        sortedEntries.forEach(([key, group]) => {
          const avgNDVI = group.ndviValues.length > 0 
            ? (group.ndviValues.reduce((a, b) => a + b, 0) / group.ndviValues.length).toFixed(4)
            : '--';
          const avgSalinity = group.salinityValues.length > 0
            ? (group.salinityValues.reduce((a, b) => a + b, 0) / group.salinityValues.length).toFixed(4)
            : '--';
          const avgPrecipitation = group.precipitationValues.length > 0
            ? (group.precipitationValues.reduce((a, b) => a + b, 0) / group.precipitationValues.length).toFixed(2)
            : '--';
          const totalPoints = Math.max(
            group.ndviValues.length,
            group.salinityValues.length,
            group.precipitationValues.length
          );

          csvRows.push([
            group.region,
            group.month,
            avgNDVI,
            avgSalinity,
            avgPrecipitation,
            totalPoints
          ].join(','));
        });

        // 下载CSV
        const blob = new Blob(['\ufeff' + csvRows.join('\n')], { type: 'text/csv;charset=utf-8;' });
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = `黄骅地区区域月度数据_${new Date().toISOString().slice(0, 10)}.csv`;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);

        showToast(`已导出 ${sortedEntries.length} 条区域月度数据`, 'success');
      });
    }

    // 图表双击重置缩放（数据指标）
    const chartCanvas = document.getElementById('myChart');
    if (chartCanvas) {
      chartCanvas.addEventListener('dblclick', function() {
        if (myChart && myChart.resetZoom) {
          myChart.resetZoom();
          showToast('已重置图表缩放', 'info');
        }
      });
    }

    // 图表双击重置缩放（地区数据）
    const regionChartCanvas = document.getElementById('regionChart');
    if (regionChartCanvas) {
      regionChartCanvas.addEventListener('dblclick', function() {
        if (regionChart && regionChart.resetZoom) {
          regionChart.resetZoom();
          showToast('已重置地区图表缩放', 'info');
        }
      });
    }

    // 关于模态框控制
    const aboutBtn = document.getElementById('aboutBtn');
    if (aboutBtn) aboutBtn.addEventListener('click', function () { document.getElementById('aboutModal').classList.remove('hidden'); });
    const closeModal = document.getElementById('closeModal');
    if (closeModal) closeModal.addEventListener('click', function () { document.getElementById('aboutModal').classList.add('hidden'); });
    const closeModalBtn = document.getElementById('closeModalBtn');
    if (closeModalBtn) closeModalBtn.addEventListener('click', function () { document.getElementById('aboutModal').classList.add('hidden'); });
    const aboutModal = document.getElementById('aboutModal');
    if (aboutModal) aboutModal.addEventListener('click', function (e) { if (e.target === this) this.classList.add('hidden'); });

    // 主题切换
    const themeToggle = document.getElementById('themeToggle');
    if (themeToggle) themeToggle.addEventListener('click', function () {
      const willDark = !root.classList.contains('dark');
      root.classList.toggle('dark', willDark);
      localStorage.setItem('theme', willDark ? 'dark' : 'light');
      const icon = this.querySelector('i');
      if (icon) {
        if (willDark) {
          icon.classList.remove('fa-moon-o');
          icon.classList.add('fa-sun-o', 'text-yellow-500');
        } else {
          icon.classList.remove('fa-sun-o', 'text-yellow-500');
          icon.classList.add('fa-moon-o');
        }
      }
    });

    // 平滑滚动（若有锚点）
    document.querySelectorAll('a[href^="#"]').forEach(anchor => {
      anchor.addEventListener('click', function (e) {
        e.preventDefault();
        const targetId = this.getAttribute('href');
        if (targetId === '#') return;
        const targetElement = document.querySelector(targetId);
        if (targetElement) targetElement.scrollIntoView({ behavior: 'smooth' });
      });
    });

    // 点位显示/隐藏（在 bindEventListeners 内以访问正确的 geoData 和 monthlyChartData）
    const toggleMarkersBtn = document.getElementById('toggleMarkers');
    if (toggleMarkersBtn) {
      toggleMarkersBtn.addEventListener('click', function() {
        markersVisible = !markersVisible;
        const icon = this.querySelector('i');
        const text = this.querySelector('span');
        if (markersVisible) {
          icon.classList.remove('text-gray-400');
          text.textContent = '隐藏点位';
          updateMapMarkers(geoData, currentDataType, currentMarkerSize, monthlyChartData || initialData.monthlyChartData);
        } else {
          icon.classList.add('text-gray-400');
          text.textContent = '显示点位';
          if (markersLayer) markersLayer.clearLayers();
        }
      });
    }
  }

   // 创建图表的工厂函数（支持 line/bar/scatter）
  function createChart(type, ctx, { labels, ndviData, salinityData, temperatureData, precipitationData }, tooltipId = 'chartjs-tooltip') {
    // 检查zoom插件是否加载
    if (typeof Chart !== 'undefined' && Chart.register) {
      console.log('Chart.js 版本:', Chart.version);
      console.log('已注册的插件:', Object.keys(Chart.registry.plugins.items));
    }
    
    const datasets = [
      { label: 'NDVI', data: ndviData, borderColor: '#52C41A', backgroundColor: type === 'line' ? 'rgba(82,196,26,0.12)' : 'rgba(82,196,26,0.7)', fill: type === 'line', tension: 0.2, pointRadius: type === 'scatter' ? 4 : 2 },
      { label: '盐度指数', data: salinityData, borderColor: '#FF4D4F', backgroundColor: type === 'line' ? 'rgba(255,77,79,0.08)' : 'rgba(255,77,79,0.7)', fill: false, tension: 0.2, pointRadius: type === 'scatter' ? 4 : 2 },
      { label: '温度(°C)', data: temperatureData, borderColor: '#FAAD14', backgroundColor: type === 'line' ? 'rgba(250,173,20,0.08)' : 'rgba(250,173,20,0.7)', fill: false, tension: 0.2, pointRadius: type === 'scatter' ? 4 : 2 },
      { label: '降水量(mm)', data: precipitationData, borderColor: '#1890FF', backgroundColor: type === 'line' ? 'rgba(24,144,255,0.08)' : 'rgba(24,144,255,0.7)', fill: false, tension: 0.2, pointRadius: type === 'scatter' ? 4 : 2 }
    ];

    // 散点图需要 x,y 对象
    if (type === 'scatter') {
      datasets.forEach((d, idx) => {
        const arr = [ndviData, salinityData, temperatureData, precipitationData][idx];
        d.data = arr.map((v, i) => ({ x: i, y: v }));
      });
    }

    return new Chart(ctx, {
      type: type === 'scatter' ? 'scatter' : (type === 'bar' ? 'bar' : 'line'),
      data: { labels, datasets },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        animation: { duration: 800, easing: 'easeOutQuart' },
        scales: { 
          x: { 
            display: true, 
            title: { display: true, text: '时间' }, 
            grid: { color: 'rgba(0,0,0,0.05)' } 
          }, 
          y: { 
            display: true, 
            title: { display: true, text: '指标值' }, 
            grid: { color: 'rgba(0,0,0,0.05)' },
            // 允许Y轴自动调整范围以适应可见数据
            beginAtZero: false
          } 
        },
        plugins: { 
          legend: { 
            position: 'top',
            // 点击图例时重新计算Y轴范围
            onClick: function(e, legendItem, legend) {
              const index = legendItem.datasetIndex;
              const chart = legend.chart;
              const meta = chart.getDatasetMeta(index);
              
              // 切换数据集可见性
              meta.hidden = meta.hidden === null ? !chart.data.datasets[index].hidden : null;
              
              // 更新图表并重置缩放以适应新的数据范围
              chart.update();
              
              // 如果安装了zoom插件，重置缩放
              if (chart.resetZoom) {
                chart.resetZoom();
              }
            }
          }, 
          tooltip: { 
            enabled: false,  // 禁用默认的跟随鼠标的tooltip
            external: function(context) {
              // 自定义tooltip显示在固定位置
              let tooltipEl = document.getElementById(tooltipId);
              
              // 隐藏tooltip如果没有数据
              const tooltipModel = context.tooltip;
              if (tooltipModel.opacity === 0) {
                if (tooltipEl) {
                  tooltipEl.style.display = 'none';
                }
                return;
              }
              
              // 构建tooltip内容 - 始终显示所有数据集
              if (tooltipModel.dataPoints && tooltipModel.dataPoints.length > 0) {
                const dataIndex = tooltipModel.dataPoints[0].dataIndex;
                const chart = context.chart;
                const datasets = chart.data.datasets;
                const label = chart.data.labels[dataIndex];
                
                // 横向排列：时间 + 各个指标
                let innerHtml = '<span style="font-weight: 600; color: #165DFF; margin-right: 16px;">' + label + '</span>';
                
                // 遍历所有数据集（不管是否隐藏）
                datasets.forEach((dataset, i) => {
                  const value = dataset.data[dataIndex];
                  const color = dataset.borderColor || dataset.backgroundColor;
                  
                  innerHtml += '<span style="display: inline-flex; align-items: center; margin-right: 12px;">';
                  innerHtml += '<span style="display: inline-block; width: 10px; height: 10px; border-radius: 50%; background: ' + color + '; margin-right: 6px;"></span>';
                  innerHtml += '<span style="font-size: 13px; color: #333; white-space: nowrap;">' + dataset.label + ': ';
                  
                  // 处理null、undefined或999的情况，显示为"--"
                  if (value === null || value === undefined || value === 999) {
                    innerHtml += '--';
                  } else {
                    const numValue = typeof value === 'object' ? value.y : value;
                    innerHtml += numValue.toFixed(2);
                  }
                  
                  innerHtml += '</span>';
                  innerHtml += '</span>';
                });
                
                const container = tooltipEl.querySelector('.inline-flex');
                if (container) {
                  container.innerHTML = innerHtml;
                }
              }
              
              // 显示tooltip
              if (tooltipEl) {
                tooltipEl.style.display = 'block';
              }
            }
          },
          zoom: {
            zoom: {
              wheel: {
                enabled: true,
                speed: 0.1
              },
              pinch: {
                enabled: true
              },
              mode: 'xy'
            },
            pan: {
              enabled: true,
              mode: 'xy',
              modifierKey: null  // 不需要按住任何键，直接拖拽即可平移
            }
          }
        }
      }
    });
  }

  // 工具函数：显示加载指示器
  function showLoadingIndicator(message) {
    // 创建或更新加载指示器
    let loader = document.getElementById('customLoader');
    if (!loader) {
      loader = document.createElement('div');
      loader.id = 'customLoader';
      loader.className = 'fixed inset-0 bg-black/50 flex items-center justify-center z-[100]';
      loader.innerHTML = `
        <div class="bg-white rounded-xl p-6 flex flex-col items-center space-y-4 card-shadow">
          <div class="animate-spin rounded-full h-12 w-12 border-4 border-primary border-t-transparent"></div>
          <p class="text-gray-700 font-medium" id="loaderMessage">${message}</p>
        </div>
      `;
      document.body.appendChild(loader);
    } else {
      document.getElementById('loaderMessage').textContent = message;
      loader.classList.remove('hidden');
    }
  }

  function hideLoadingIndicator() {
    const loader = document.getElementById('customLoader');
    if (loader) {
      loader.classList.add('hidden');
    }
  }

  // 工具函数：显示成功消息
  function showSuccessMessage(message) {
    showToast(message, 'success');
  }

  // 工具函数：显示错误消息
  function showErrorMessage(message) {
    showToast(message, 'error');
  }

  // 通用Toast提示
  function showToast(message, type = 'info') {
    const toast = document.createElement('div');
    const bgColor = type === 'success' ? 'bg-green-500' : type === 'error' ? 'bg-red-500' : 'bg-blue-500';
    const icon = type === 'success' ? 'fa-check-circle' : type === 'error' ? 'fa-exclamation-circle' : 'fa-info-circle';
    
    toast.className = `fixed top-20 right-4 ${bgColor} text-white px-6 py-3 rounded-lg card-shadow flex items-center space-x-3 z-[101] animate-fade-in`;
    toast.innerHTML = `
      <i class="fa ${icon}"></i>
      <span>${message}</span>
    `;
    
    document.body.appendChild(toast);
    
    setTimeout(() => {
      toast.style.opacity = '0';
      toast.style.transform = 'translateY(-20px)';
      toast.style.transition = 'all 0.3s';
      setTimeout(() => toast.remove(), 300);
    }, 3000);
  }

  // AI悬浮窗控制
  const aiFloatBtn = document.getElementById('aiFloatBtn');
  const aiModal = document.getElementById('aiModal');
  const aiFrame = document.getElementById('aiFrame');

  if (aiFloatBtn) {
    aiFloatBtn.addEventListener('click', () => {
      aiModal.style.display = 'flex';
    });
  }

  if (aiModal) {
    aiModal.addEventListener('click', (e) => {
      if (e.target === aiModal) {
        aiModal.style.display = 'none';
      }
    });
  }

});