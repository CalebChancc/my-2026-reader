// ==========================================
// 第一部分：設定幕後幫手與全域變數
// ==========================================
pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

let db;              
let pdfDoc = null;   
let currentPage = 1; 

// 【新增】一個專門用來記住所有高亮標註的筆記本 (物件)
let highlightsData = {}; 

// ==========================================
// 第二部分：開啟瀏覽器的秘密倉庫 (IndexedDB)
// ==========================================
const request = indexedDB.open("MyPDFDatabase", 1);

request.onupgradeneeded = function(event) {
    db = event.target.result;
    if (!db.objectStoreNames.contains('pdfStore')) {
        db.createObjectStore('pdfStore');
    }
};

request.onsuccess = function(event) {
    db = event.target.result;
    console.log("資料庫連接成功！");
    loadPdfFromDatabase(); 
};

request.onerror = function(event) {
    console.error("資料庫打開失敗:", event.target.error);
};

// ==========================================
// 第三部分：處理上傳動作
// ==========================================
const fileUpload = document.getElementById('file-upload');
fileUpload.addEventListener('change', function(e) {
    const file = e.target.files[0]; 
    if (!file) return; 

    const reader = new FileReader();
    reader.onload = function(event) {
        const pdfData = event.target.result;
        const transaction = db.transaction(['pdfStore'], 'readwrite');
        const store = transaction.objectStore('pdfStore');
        store.put(pdfData, 'myPdf');
        
        // 上傳新檔案時，順便把舊的高亮紀錄清空
        highlightsData = {};
        store.put(highlightsData, 'myHighlights');

        transaction.oncomplete = function() {
            alert("PDF 上傳成功！");
            currentPage = 1; 
            loadPdfFromDatabase(); 
        };
    };
    reader.readAsArrayBuffer(file);
});

// ==========================================
// 第四部分：讀取 PDF 與 高亮紀錄
// ==========================================
function loadPdfFromDatabase() {
    const transaction = db.transaction(['pdfStore'], 'readonly');
    const store = transaction.objectStore('pdfStore');
    
    // 【新增】先去倉庫把以前存的「高亮紀錄」拿出來
    const getHighlights = store.get('myHighlights');
    getHighlights.onsuccess = function(event) {
        if (event.target.result) {
            highlightsData = event.target.result; // 把紀錄抄寫到我們的筆記本裡
        }
    };

    // 接著拿 PDF 檔案
    const getPdf = store.get('myPdf'); 
    getPdf.onsuccess = function(event) {
        const pdfData = event.target.result;
        if (pdfData) {
            const loadingTask = pdfjsLib.getDocument({ data: pdfData });
            loadingTask.promise.then(function(pdf) {
                pdfDoc = pdf; 
                document.getElementById('tools').style.display = 'flex'; 
                document.getElementById('page-count').textContent = pdf.numPages;
                renderPage(currentPage);
            });
        }
    };
}

// ==========================================
// 第五部分：渲染 PDF 畫面
// ==========================================
function renderPage(num) {
    pdfDoc.getPage(num).then(function(page) {
        const scale = 2.0; 
        const viewport = page.getViewport({ scale: scale });

        const viewer = document.getElementById('pdf-viewer');
        viewer.innerHTML = ''; 

        const pageWrapper = document.createElement('div');
        pageWrapper.className = 'page-wrapper';
        pageWrapper.style.width = (viewport.width / scale) + 'px';
        pageWrapper.style.height = (viewport.height / scale) + 'px';

        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');
        canvas.height = viewport.height;
        canvas.width = viewport.width;
        canvas.style.width = '100%';
        canvas.style.height = '100%';

        pageWrapper.appendChild(canvas);
        viewer.appendChild(pageWrapper);

        const renderContext = { canvasContext: ctx, viewport: viewport };
        page.render(renderContext).promise.then(function() {
            const textLayerDiv = document.createElement('div');
            textLayerDiv.className = 'textLayer';
            textLayerDiv.style.setProperty('--scale-factor', viewport.scale); 
            pageWrapper.appendChild(textLayerDiv);

            page.getTextContent().then(function(textContent) {
                pdfjsLib.renderTextLayer({
                    textContent: textContent,
                    container: textLayerDiv,
                    viewport: viewport,
                    textDivs: []
                });
                
                // 【新增】底圖跟隱形文字都準備好之後，我們把這頁的高亮色塊畫上去！
                drawHighlightsOnPage(num, pageWrapper);
            });
        });

        document.getElementById('page-num').textContent = num;
    });
}

// ==========================================
// 第六部分：翻頁功能
// ==========================================
document.getElementById('prev-page').addEventListener('click', function() {
    if (currentPage <= 1) return; 
    currentPage--;
    renderPage(currentPage);
});

document.getElementById('next-page').addEventListener('click', function() {
    if (currentPage >= pdfDoc.numPages) return; 
    currentPage++;
    renderPage(currentPage);
});

// ==========================================
// 第七部分：【核心】高亮標註功能
// ==========================================

// 1. 綁定顏色按鈕的點擊事件
const colorBtns = document.querySelectorAll('.color-btn');
colorBtns.forEach(btn => {
    btn.addEventListener('click', function() {
        const color = this.dataset.color; // 取得按鈕上設定好的顏色
        addHighlight(color);
    });
});

// 2. 測量並畫出高亮色塊的函數
function addHighlight(color) {
    // 取得使用者現在反白選取的文字
    const selection = window.getSelection();
    if (selection.isCollapsed) {
        alert('請先用滑鼠反白選取你要標註的文字喔！');
        return;
    }

    // 取得選取文字的範圍資訊
    const range = selection.getRangeAt(0);
    const rects = range.getClientRects(); 
    const pageWrapper = document.querySelector('.page-wrapper');
    const wrapperRect = pageWrapper.getBoundingClientRect();

    // 準備一個新的標註紀錄包
    const newHighlight = {
        id: "hl_" + Date.now(), // 給它一個獨一無二的隨機身分證字號
        color: color,
        rects: [] // 用來裝好幾個小色塊的位置 (因為文字可能會換行)
    };

    // 把每一個字詞的方塊位置換算出來
    for (let i = 0; i < rects.length; i++) {
        const rect = rects[i];
        // 計算相對於頁面容器的精準位置
        const top = rect.top - wrapperRect.top;
        const left = rect.left - wrapperRect.left;
        
        newHighlight.rects.push({
            top: top, left: left, width: rect.width, height: rect.height
        });
        
        // 馬上在畫面上畫出這個色塊
        createHighlightDiv(top, left, rect.width, rect.height, color, newHighlight.id, pageWrapper);
    }

    // 把這筆紀錄抄寫到筆記本裡，然後存進資料庫
    if (!highlightsData[currentPage]) {
        highlightsData[currentPage] = [];
    }
    highlightsData[currentPage].push(newHighlight);
    saveHighlightsToDB();

    // 畫完之後，把文字的反白狀態解除，畫面比較乾淨
    selection.removeAllRanges();
}

// 3. 把高亮紀錄存進資料庫的函數
function saveHighlightsToDB() {
    const transaction = db.transaction(['pdfStore'], 'readwrite');
    const store = transaction.objectStore('pdfStore');
    store.put(highlightsData, 'myHighlights');
}

// 4. 重整畫面時，把舊的高亮重新畫出來的函數
function drawHighlightsOnPage(pageNum, pageWrapper) {
    const pageHighlights = highlightsData[pageNum] || [];
    pageHighlights.forEach(hl => {
        hl.rects.forEach(rect => {
            createHighlightDiv(rect.top, rect.left, rect.width, rect.height, hl.color, hl.id, pageWrapper);
        });
    });
}

// 5. 製造色塊元件，並加上「點擊刪除」功能的函數
function createHighlightDiv(top, left, width, height, color, id, container) {
    const div = document.createElement('div');
    div.className = 'custom-highlight';
    div.style.top = top + 'px';
    div.style.left = left + 'px';
    div.style.width = width + 'px';
    div.style.height = height + 'px';
    div.style.backgroundColor = color;
    div.dataset.id = id; 
    
    // 當滑鼠點擊這個色塊時... (橡皮擦功能)
    div.addEventListener('click', function() {
        if(confirm('要刪除這個高亮標註嗎？')) {
            // 從畫面上清掉同一個 ID 的所有色塊
            const elements = document.querySelectorAll(`.custom-highlight[data-id="${id}"]`);
            elements.forEach(el => el.remove());
            
            // 從筆記本資料裡把這筆紀錄刪除
            const pageHighlights = highlightsData[currentPage] || [];
            highlightsData[currentPage] = pageHighlights.filter(hl => hl.id !== id);
            
            // 更新回資料庫
            saveHighlightsToDB();
        }
    });
    container.appendChild(div);
}

// 6. 清除整頁標註的按鈕功能
document.getElementById('clear-highlight-btn').addEventListener('click', function() {
    if(confirm('確定要清除這一頁所有的標註嗎？無法復原喔！')) {
        highlightsData[currentPage] = [];
        saveHighlightsToDB();
        renderPage(currentPage); // 重新畫一次這頁，色塊就會消失
    }
});