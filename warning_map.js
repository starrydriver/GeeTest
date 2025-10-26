// map.js - 黄骅盐碱预警平台地图模块（ES Module）
// 依赖全局 Leaflet (L)

// 颜色映射 - 优化盐碱化相关配色
export function getColorByValue(value, dataType) {
  switch (dataType) {
    case 'ndvi': // 归一化植被指数 - 植被越茂盛绿色越深
      if (value < 0.2) return '#FF4500';   // 红橙色系表示植被稀疏（可能盐碱化）
      if (value < 0.4) return '#FFD700';
      if (value < 0.6) return '#7CFC00';
      if (value < 0.8) return '#228B22';
      return '#006400';
    case 'salinity': // 盐碱化程度 - 程度越高紫色越深
      if (value < 0.2) return '#87CEFA';   // 浅蓝表示轻度
      if (value < 0.4) return '#4682B4';
      if (value < 0.6) return '#9370DB';
      if (value < 0.8) return '#8A2BE2';
      return '#4B0082';                    // 深紫表示重度盐碱化
    case 'temperature': // 温度
      if (value < -10) return '#000080';
      if (value < 0) return '#0000FF';
      if (value < 10) return '#00BFFF';
      if (value < 20) return '#00FF00';
      if (value < 30) return '#FFFF00';
      if (value < 40) return '#FF8C00';
      return '#FF0000';
    case 'precipitation': // 降水量
      if (value < 50) return '#E6F7FF';
      if (value < 100) return '#91D5FF';
      if (value < 150) return '#1890FF';
      return '#0050B3';
    default:
      return '#000000';
  }
}

// 初始化地图 - 使用黄骅市卫星图底图
export function initMap({ containerId = 'map', 
                         center = [38.48, 117.33], // 黄骅市中心更精确坐标
                         zoom = 11, 
                         onBlankClick = null } = {}) {
  const map = L.map(containerId, { 
    zoomControl: true,
    attributionControl: false // 后续统一设置 attribution
  }).setView(center, zoom);

  // 添加高德卫星地图底图
  L.tileLayer('https://webst0{s}.is.autonavi.com/appmaptile?style=6&x={x}&y={y}&z={z}', {
    subdomains: ['1', '2', '3', '4'],
    maxZoom: 18,
    minZoom: 8
  }).addTo(map);

  // 添加高德卫星图标注层
  L.tileLayer('https://webst0{s}.is.autonavi.com/appmaptile?style=8&x={x}&y={y}&z={z}', {
    subdomains: ['1', '2', '3', '4'],
    maxZoom: 18,
    minZoom: 8
  }).addTo(map);

  // 添加统一的版权信息
  L.control.attribution({
    prefix: `© 高德地图 | 黄骅盐碱地预警平台 v${APP_VERSION || '1.0.0'}`
  }).addTo(map);

  if (typeof onBlankClick === 'function') {
    map.on('click', onBlankClick);
  }

  // 地图容器样式优化（适配预警平台UI）
  const mapContainer = document.getElementById(containerId);
  if (mapContainer) {
    mapContainer.style.position = 'relative';
    mapContainer.style.zIndex = '1';
    mapContainer.style.boxShadow = '0 2px 10px rgba(0, 0, 0, 0.1)';
  }

  // 添加地图加载完成事件
  map.on('load', () => {
    console.log('黄骅市地图加载完成');
    // 可在此处触发平台的地图就绪事件
    if (window.mapReadyCallback) {
      window.mapReadyCallback(map);
    }
  });

  return map;
}

// 添加点位标记 - 优化盐碱地数据展示
export function addMarkers(map, geoData, { 
  dataType = 'salinity',  // 默认显示盐碱化数据
  markerSize = 6, 
  onPointClick = null,
  cluster = false  // 新增聚合功能，处理大量点位
} = {}) {
  // 处理聚合显示
  const layer = cluster ? L.markerClusterGroup({
    showCoverageOnHover: false,
    maxClusterRadius: 30,
    iconCreateFunction: cluster => {
      const count = cluster.getChildCount();
      return L.divIcon({
        html: `<div class="marker-cluster">${count}</div>`,
        className: 'custom-marker-cluster',
        iconSize: L.point(30, 30)
      });
    }
  }) : L.layerGroup();

  geoData.forEach(point => {
    // 确保坐标格式正确
    const lat = point.coordinates?.[1] || point.latitude;
    const lng = point.coordinates?.[0] || point.longitude;
    if (!lat || !lng) return;

    const value = point[dataType];
    const color = getColorByValue(value, dataType);
    
    // 创建盐碱地标记点
    const marker = L.circleMarker([lat, lng], {
      radius: markerSize,
      fillColor: color,
      color: '#ffffff',    // 白色边框增强对比度
      weight: 1,
      opacity: 1,
      fillOpacity: 0.9,
      stroke: true
    });

    // 添加Tooltip显示详细信息
    const tooltipContent = `
      <div class="marker-tooltip">
        <strong>${point.name || '监测点'}</strong>
        <div>位置: ${lat.toFixed(6)}, ${lng.toFixed(6)}</div>
        <div>${getDataTypeLabel(dataType)}: ${value.toFixed(2)}</div>
        ${point.area ? `<div>面积: ${point.area} 公顷</div>` : ''}
        ${point.date ? `<div>更新: ${formatDate(point.date)}</div>` : ''}
      </div>
    `;
    marker.bindTooltip(tooltipContent, {
      className: 'custom-tooltip',
      maxWidth: 200,
      direction: 'top'
    });

    // 点击事件
    marker.on('click', (e) => {
      L.DomEvent.stopPropagation(e);
      if (typeof onPointClick === 'function') {
        onPointClick(point, marker);
      }
    });

    marker.addTo(layer);
  });

  layer.addTo(map);
  return layer;
}

// 清除标记
export function clearMarkers(layer) {
  if (layer && layer.clearLayers) {
    layer.clearLayers();
  } else if (layer && layer.removeLayers) {
    // 处理聚合图层
    layer.removeLayers(layer.getLayers());
  }
}

// 加载行政区域（乡镇）并上图，支持点击高亮
export function addRegions(map, onRegionClick = null) {
  window.regionLayers = [];
  const regionFiles = [
    'geo_临港化工园区.json','geo_南大港管理区.json','geo_南排河镇.json','geo_吕桥镇.json',
    'geo_国营中捷农场.json','geo_官庄乡.json','geo_常郭乡.json','geo_新村回族乡.json',
    'geo_旧城镇.json','geo_滕庄子乡.json','geo_羊三木回族乡.json','geo_羊二庄回族乡.json',
    'geo_骅东街道.json','geo_骅中街道.json','geo_骅西街道.json','geo_黄骅港开发区.json',
    'geo_黄骅镇.json','geo_齐家务乡.json'
  ];
  // 优化区域颜色 - 采用更和谐的蓝色系渐变
  const colors = [
    '#165DFF','#36BFFA','#4080FF','#6AA1FF','#94BFFF','#BEDAFF',
    '#1890FF','#40A9FF','#69C0FF','#91D5FF','#BAE7FF','#E6F7FF',
    '#0050B3','#0066CC','#0080FF','#409EFF','#80BDFF','#B3D1FF'
  ];

  let loadedCount = 0; 
  const allBounds = L.latLngBounds();
  
  regionFiles.forEach((filename, index) => {
    const filePath = `../Geo/${filename}`;
    fetch(filePath)
      .then(r => { 
        if (!r.ok) throw new Error(`无法加载区域文件: ${filename}`); 
        return r.json(); 
      })
      .then(geojson => {
        const color = colors[index % colors.length];
        const regionName = filename.replace('geo_', '').replace('.json', '').trim();
        
        const regionLayer = L.geoJSON(geojson, {
          style: { 
            color: '#ffffff',    // 白色边界
            weight: 1.5, 
            fillColor: color, 
            fillOpacity: 0.4, 
            clickable: true, 
            interactive: true 
          },
          onEachFeature: (feature, layer) => {
            // 绑定区域名称提示
            layer.bindTooltip(regionName, { 
              permanent: false, 
              direction: 'auto',
              className: 'region-tooltip'
            });
            
            // 区域点击事件
            layer.on('click', function() {
              // 重置其他区域样式
              if (window.regionLayers) {
                window.regionLayers.forEach(regLayer => {
                  regLayer.setStyle({ 
                    weight: 1.5, 
                    fillOpacity: 0.4 
                  });
                });
              }
              // 高亮当前区域
              this.setStyle({ 
                weight: 3, 
                fillOpacity: 0.6 
              });
              
              // 触发外部回调
              if (typeof onRegionClick === 'function') {
                onRegionClick({
                  name: regionName,
                  bounds: this.getBounds(),
                  feature: feature
                });
              }
            });
            
            window.regionLayers.push(layer);
          }
        }).addTo(map);

        // 扩展地图边界
        if (regionLayer.getBounds) {
          try { 
            allBounds.extend(regionLayer.getBounds()); 
          } catch (e) {
            console.warn(`无法获取区域边界: ${regionName}`, e);
          }
        }
        
        loadedCount++;
        // 所有区域加载完成后调整视野
        if (loadedCount === regionFiles.length && !allBounds.isEmpty()) {
          map.fitBounds(allBounds, { padding: [50, 50] });
        }
      })
      .catch(err => { 
        console.error(err);
        loadedCount++;
      });
  });
}

// 辅助函数：获取数据类型标签
function getDataTypeLabel(type) {
  const labels = {
    'ndvi': '植被指数',
    'salinity': '盐碱化程度',
    'temperature': '温度 (°C)',
    'precipitation': '降水量 (mm)'
  };
  return labels[type] || type;
}

// 辅助函数：格式化日期
function formatDate(dateStr) {
  if (!dateStr) return '';
  const date = new Date(dateStr);
  return date.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit'
  });
}

// 新增：添加盐碱地多边形区域
export function addSalineAreas(map, areasData) {
  const areaLayer = L.layerGroup().addTo(map);
  
  areasData.forEach(area => {
    const { coordinates, level, name, area: areaSize } = area;
    if (!coordinates || !coordinates.length) return;
    
    // 根据盐碱化等级设置颜色
    const color = getColorByValue(level, 'salinity');
    
    const polygon = L.polygon(coordinates, {
      color: color,
      weight: 2,
      fillColor: color,
      fillOpacity: 0.3,
      dashArray: '5, 5'
    }).addTo(areaLayer);
    
    // 添加提示信息
    polygon.bindTooltip(`
      <div class="area-tooltip">
        <strong>${name || '盐碱地块'}</strong>
        <div>等级: ${level.toFixed(2)}</div>
        <div>面积: ${areaSize ? areaSize + ' 公顷' : '未知'}</div>
      </div>
    `);
  });
  
  return areaLayer;
}