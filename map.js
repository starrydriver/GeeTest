// map.js - 地图相关逻辑模块（ES Module）
// 依赖全局 Leaflet (L)

// 颜色映射
export function getColorByValue(value, dataType) {
  switch (dataType) {
    case 'ndvi':
      if (value < 0.2) return '#FF0000';
      if (value < 0.4) return '#FFA500';
      if (value < 0.6) return '#FFFF00';
      if (value < 0.8) return '#00FF00';
      return '#008000';
    case 'salinity':
      if (value < 0.2) return '#0000FF';
      if (value < 0.4) return '#4B0082';
      if (value < 0.6) return '#800080';
      if (value < 0.8) return '#9400D3';
      return '#9932CC';
    case 'temperature':
      if (value < -10) return '#000080';
      if (value < 0) return '#0000FF';
      if (value < 10) return '#00BFFF';
      if (value < 20) return '#00FF00';
      if (value < 30) return '#FFFF00';
      if (value < 40) return '#FF8C00';
      return '#FF0000';
    case 'precipitation':
      if (value < 50) return '#E6F7FF';
      if (value < 100) return '#91D5FF';
      if (value < 150) return '#1890FF';
      return '#0050B3';
    default:
      return '#000000';
  }
}

// 初始化地图
export function initMap({ containerId = 'map', center = [38.6145, 117.1506], zoom = 12, onBlankClick = null } = {}) {
  const map = L.map(containerId, { zoomControl: true }).setView(center, zoom);

  L.tileLayer('https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png', {
    attribution: '&copy; OpenStreetMap contributors &copy; CARTO',
    subdomains: 'abcd',
    maxZoom: 19
  }).addTo(map);

  if (typeof onBlankClick === 'function') {
    map.on('click', onBlankClick);
  }

  // 地图容器层级修正
  const mapContainer = document.getElementById(containerId);
  if (mapContainer) {
    mapContainer.style.position = 'relative';
    mapContainer.style.zIndex = '1';
  }
  return map;
}

// 添加点位标记
export function addMarkers(map, geoData, { dataType = 'ndvi', markerSize = 5, onPointClick = null } = {}) {
  const layer = L.layerGroup().addTo(map);
  geoData.forEach(point => {
    const value = point[dataType];
    const color = getColorByValue(value, dataType);
    const marker = L.circleMarker([point.coordinates[1], point.coordinates[0]], {
      radius: markerSize,
      fillColor: color,
      color: '#000',
      weight: 0.5,
      opacity: 1,
      fillOpacity: 0.8
    }).addTo(layer);

    marker.on('click', (e) => {
      L.DomEvent.stopPropagation(e);
      if (typeof onPointClick === 'function') onPointClick(point);
    });

    // 如果盐度 > 0.2，添加跳动的倒三角警示符号
    if (point.salinity != null && point.salinity > 0.2) {
      const warningIcon = L.divIcon({
        className: 'salinity-warning-marker',
        html: '<div class="salinity-warning-icon"></div>',
        iconSize: [16, 16],
        iconAnchor: [8, 8]
      });
      
      const warningMarker = L.marker([point.coordinates[1], point.coordinates[0]], {
        icon: warningIcon,
        interactive: false // 不响应点击事件，避免干扰原点位
      }).addTo(layer);
    }
  });
  return layer;
}

export function clearMarkers(layer) {
  if (layer && layer.clearLayers) layer.clearLayers();
}

// 加载行政区域（乡镇）并上图，支持点击高亮
export function addRegions(map) {
  window.regionLayers = [];
  const regionFiles = [
    'geo_临港化工园区.json','geo_南大港管理区.json','geo_南排河镇.json','geo_吕桥镇.json','geo_国营中捷农场.json','geo_官庄乡.json','geo_常郭乡.json','geo_新村回族乡.json','geo_旧城镇.json','geo_滕庄子乡.json','geo_羊三木回族乡.json','geo_羊二庄回族乡.json','geo_骅东街道.json','geo_骅中街道.json','geo_骅西街道.json','geo_黄骅港开发区.json','geo_黄骅镇.json','geo_齐家务乡.json'
  ];
  const colors = ['#165DFF','#36CFC9','#722ED1','#1890FF','#52C41A','#FAAD14','#F5222D','#FF8C00','#9400D3','#00CED1','#FF1493','#00FF7F','#FFD700','#4B0082','#FF6347','#008000','#800080','#FF4500'];

  let loadedCount = 0; const allBounds = L.latLngBounds();
  regionFiles.forEach((filename, index) => {
    const filePath = `Geo/${filename}`;
    fetch(filePath)
      .then(r => { if (!r.ok) throw new Error(`无法加载 ${filename}`); return r.json(); })
      .then(geojson => {
        const color = colors[index % colors.length];
        // 从文件名提取区域名称：geo_常郭乡.json -> 常郭乡
        const regionName = filename.replace(/^geo_/, '').replace(/\.json$/, '').trim();
        
        console.log(`✓ 加载区域: ${regionName} (文件: ${filename})`);
        
        const regionLayer = L.geoJSON(geojson, {
          style: { color, weight: 1, fillColor: color, fillOpacity: 0.3, clickable: true, interactive: true },
          onEachFeature: (feature, layer) => {
            layer.bindTooltip(regionName, { permanent: false, direction: 'auto' });
            layer.on('click', function(e) {
              L.DomEvent.stopPropagation(e);
              if (window.regionLayers) {
                window.regionLayers.forEach(regLayer => {
                  regLayer.setStyle({ weight: 1, color: regLayer._originalColor || color, fillOpacity: 0.3 });
                });
              }
              this.setStyle({ weight: 3, color, fillOpacity: 0.3 });
              
              console.log(`🗺️ 点击区域: "${regionName}"`);
              
              try {
                window.dispatchEvent(new CustomEvent('region-click', { detail: { name: regionName } }));
              } catch (e) {
                console.error('派发区域点击事件失败:', e);
              }
            });
            layer._originalColor = color;
          }
        }).addTo(map);

        regionLayer.eachLayer(layer => { window.regionLayers.push(layer); });
        if (regionLayer && regionLayer.getBounds) {
          try { allBounds.extend(regionLayer.getBounds()); } catch (e) {}
        }
        loadedCount++;
        if (loadedCount === regionFiles.length && !allBounds.isEmpty()) {
          map.fitBounds(allBounds, { padding: [40, 40] });
        }
      })
      .catch(err => { loadedCount++; });
  });
}