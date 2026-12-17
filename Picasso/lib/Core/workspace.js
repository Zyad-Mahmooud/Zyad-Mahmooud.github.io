function deleteFile(pathname) {
  navigator.serviceWorker.controller.postMessage({
    type: 'DELETE_FILE',
    pathname
  },
      ()=>{
        console.log("deleted");
      }
    );
}
// helper صغير حطه عندك في الصفحة
async function uploadFile(pathname, content, mimeType) {
  return new Promise((resolve, reject) => {
    const onMsg = (e) => {
      if (e.data?.pathname === pathname && e.data?.type?.startsWith('FILE_UPLOAD')) {
        navigator.serviceWorker.removeEventListener('message', onMsg);
        e.data.type === 'FILE_UPLOADED' ? resolve(e.data) : reject(e.data.error);
      }
    };
    navigator.serviceWorker.addEventListener('message', onMsg);
    const transfer = content instanceof ArrayBuffer ? [content] : undefined;
    navigator.serviceWorker.controller.postMessage(
      { type: 'UPLOAD_FILE', pathname, content, mimeType },
      transfer
    );
  });
}

async function uploadMedia(file) {
await uploadFile(`/assets/${file.name}`, await file.arrayBuffer(), file.type);
}

async function testStorage() {
  // 1. JS كـ text
await uploadFile('/uploaded/app.js', 'console.log("hi")', 'text/javascript');

/*
// 2. JS كـ ArrayBuffer
await uploadFile('/uploaded/app.js', new TextEncoder().encode('console.log("hi")').buffer, 'text/javascript');

// 3. صورة
const file = document.querySelector('input[type=file]').files[0];
await uploadFile('/projects/my-site/assets/logo.png', await file.arrayBuffer(), file.type);

// 4. أي ملف من غير ما تحدد mime، هو هيخمنه من الامتداد
await uploadFile('/workspace/style.css', 'body{margin:0}');

// 5. ملف في مشروع
await uploadFile('/projects/my-site/index.html', '<h1>Hello</h1>', 'text/html');

deleteFile("/projects/my-site/index.html");
*/
}