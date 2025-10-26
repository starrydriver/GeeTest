// 预测数据加载与处理模块

// 全局变量存储预测数据
let predictionData = null;

/**
 * 加载预测数据CSV文件
 */
export async function loadPredictionData() {
  try {
    const response = await fetch('predictions.csv');
    if (!response.ok) throw new Error('无法加载预测数据文件');
    
    const csvText = await response.text();
    
    // 使用PapaParse解析CSV
    return new Promise((resolve, reject) => {
      Papa.parse(csvText, {
        header: true,
        dynamicTyping: true,
        skipEmptyLines: true,
        complete: function(results) {
          predictionData = results.data;
          console.log('✅ 预测数据加载成功，共', predictionData.length, '条记录');
          resolve(predictionData);
        },
        error: function(error) {
          console.error('❌ 预测数据解析失败:', error);
          reject(error);
        }
      });
    });
  } catch (error) {
    console.error('❌ 加载预测数据失败:', error);
    return null;
  }
}

/**
 * 根据坐标获取某个点的预测数据
 * @param {number} lng - 经度
 * @param {number} lat - 纬度
 * @param {number} tolerance - 坐标容差（默认0.0001）
 * @returns {Array} 该点的预测数据数组，按时间排序
 */
export function getPredictionForPoint(lng, lat, tolerance = 0.0001) {
  if (!predictionData || predictionData.length === 0) {
    console.warn('⚠️ 预测数据尚未加载');
    return [];
  }
  
  // 筛选匹配坐标的数据
  const pointPredictions = predictionData.filter(item => {
    return Math.abs(item.longitude - lng) < tolerance && 
           Math.abs(item.latitude - lat) < tolerance;
  });
  
  // 按future_step排序（确保时间顺序正确）
  pointPredictions.sort((a, b) => a.future_step - b.future_step);
  
  console.log(`📊 找到 ${pointPredictions.length} 条预测数据 (坐标: ${lng}, ${lat})`);
  
  return pointPredictions;
}

/**
 * 将预测数据合并到历史数据中，用于图表显示
 * @param {Object} historicalData - 历史数据对象 {labels, ndviData, salinityData, temperatureData, precipitationData}
 * @param {Array} predictions - 预测数据数组
 * @returns {Object} 合并后的数据对象
 */
export function mergePredictionWithHistorical(historicalData, predictions) {
  if (!predictions || predictions.length === 0) {
    return historicalData;
  }
  
  // 复制历史数据
  const mergedData = {
    labels: [...historicalData.labels],
    ndviData: [...historicalData.ndviData],
    salinityData: [...historicalData.salinityData],
    temperatureData: [...historicalData.temperatureData],
    precipitationData: [...historicalData.precipitationData]
  };
  
  // 添加预测数据
  predictions.forEach(pred => {
    mergedData.labels.push(pred.future_date);
    mergedData.ndviData.push(pred.ndvi);
    mergedData.salinityData.push(pred.salinity);
    mergedData.precipitationData.push(pred.precipitation);
    
    // 温度使用null（未预测），将用直线连接
    mergedData.temperatureData.push(null);
  });
  
  return mergedData;
}

/**
 * 检查某个点是否有预测数据
 * @param {number} lng - 经度
 * @param {number} lat - 纬度
 * @returns {boolean} 是否有预测数据
 */
export function hasPredictionData(lng, lat) {
  if (!predictionData) return false;
  
  const tolerance = 0.0001;
  return predictionData.some(item => 
    Math.abs(item.longitude - lng) < tolerance && 
    Math.abs(item.latitude - lat) < tolerance
  );
}
