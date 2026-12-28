
const SIGNS = {
    'أ':'10000','ب':'01000','ت':'01100','ث':'01110',
    'ج':'01111','ح':'01111','خ':'01111','د':'11000',
    'ذ':'11000','ر':'11000','ز':'11000','س':'01111',
    'ش':'11111','ص':'00000','ض':'10000','ط':'11000',
    'ظ':'01100','ع':'11000','غ':'11100','ف':'00000',
    'ق':'00000','ك':'01111','ل':'11000','م':'01000',
    'ن':'10001','ه':'00000','و':'00000','ي':'10001',
    'ة':'01100','لا':'01001'
};

const NAMES = ['الإبهام','السبابة','الوسطى','البنصر','الخنصر'];
const NEED = 10;

const $ = id => document.getElementById(id);

const video = $('video');
const canvas = $('canvas');
const ctx = canvas.getContext('2d');
const cam = $('cam');

let running = false;
let busy = false;
let autoAdd = true;
let stream = null;

let word = '';
let current = '';
let last = '';
let count = 0;
let lastPush = 0;

let history = [];
let samples = [];
let recording = 0;

try {
    samples = JSON.parse(localStorage.getItem('signSamples')) || [];
} catch (e) {}

// إضافة الحروف للقائمة
Object.keys(SIGNS).forEach(letter => {
    $('letterSel').add(new Option(letter, letter));
});

const dist = (a, b) =>
    Math.hypot(a.x-b.x, a.y-b.y, (a.z||0)-(b.z||0));

// فحص استقامة الإصبع
function isStraight(lm, mcp, pip, tip) {
    const a = ['x','y','z'].map(k => lm[pip][k]-lm[mcp][k]);
    const b = ['x','y','z'].map(k => lm[tip][k]-lm[pip][k]);

    const dot = a[0]*b[0] + a[1]*b[1] + a[2]*b[2];

    return dot / (Math.hypot(...a) * Math.hypot(...b) || 1) > 0.5;
}

// معرفة الأصابع المفرودة
function fingers(lm) {
    const thumb = dist(lm[4], lm[17]) / (dist(lm[0], lm[9]) || 1) > 0.8;

    return [
        thumb,
        isStraight(lm,5,6,8),
        isStraight(lm,9,10,12),
        isStraight(lm,13,14,16),
        isStraight(lm,17,18,20)
    ].map(v => v ? 1 : 0);
}

// تحليل حركة اليد
function movement(lm) {
    const palm = dist(lm[0], lm[9]) || 0.001;

    history.push({
        wx: lm[0].x,
        wy: lm[0].y,
        tip: (lm[8].x-lm[0].x)/palm,
        palm
    });

    if (history.length > 20) history.shift();

    const range = arr => Math.max(...arr) - Math.min(...arr);
    const recent = history.slice(-8);

    const still =
        Math.hypot(
            range(recent.map(h => h.wx)),
            range(recent.map(h => h.wy))
        ) / palm < 0.25;

    const wristCalm =
        Math.hypot(
            range(history.map(h => h.wx)),
            range(history.map(h => h.wy))
        ) / palm < 0.5;

    let turns = 0;
    let dir = 0;
    let edge = history[0].tip;

    history.forEach(({tip}) => {
        const diff = tip - edge;

        if (Math.abs(diff) > 0.12 && Math.sign(diff) !== dir) {
            if (dir) turns++;
            dir = Math.sign(diff);
            edge = tip;
        } else if (Math.sign(diff) === dir) {
            edge = tip;
        }
    });

    return {
        still,
        wag: wristCalm && turns >= 1 &&
             range(history.map(h => h.tip)) > 0.25
    };
}

// استخراج بيانات اليد
function features(lm, isLeft) {
    const w = canvas.width;

    const pts = lm.map(p => [
        (p.x-lm[0].x)*w,
        (p.y-lm[0].y)*w,
        (p.z-lm[0].z)*w
    ]);

    const size = Math.hypot(...pts[9]) || 1;

    return pts.flatMap(([x,y,z]) => [
        (isLeft ? -x : x)/size,
        y/size,
        z/size
    ]);
}

// تحديد الحرف
function classify(f, numbers, wag) {
    const near = samples.map(s => ({
        l: s.l,
        d: Math.hypot(...s.n.map((v,i) => v-numbers[i]))
    }))
    .sort((a,b) => a.d-b.d)
    .slice(0,5);

    if (near.length && near[0].d < 1.6) {
        const votes = {};

        near.forEach(n => votes[n.l] = (votes[n.l] || 0)+1);

        const [letter, c] =
            Object.entries(votes).sort((a,b) => b[1]-a[1])[0];

        if (c >= 4) return letter;
    }

    const code = f.join('');
    const trained = new Set(samples.map(s => s.l));

    if (code === '11000' && wag && !trained.has('ر')) {
        return 'ر';
    }

    const hits = Object.keys(SIGNS).filter(
        l => SIGNS[l] === code && l !== 'ر'
    );

    return hits.length === 1 && !trained.has(hits[0])
        ? hits[0] : '';
}

// تصفير الحرف
function reset() {
    last = '';
    current = '';
    count = 0;

    $('prog').style.width = '0%';
    cam.classList.remove('hit');
    $('charOut').textContent = '—';
}

// إضافة حرف
function addLetter() {
    if (!current) return;

    word += current;
    $('word').textContent = word;

    lastPush = Date.now();
    history = [];

    reset();
}

// استقبال نتائج الكاميرا
function onResults(res) {
    if (!running) return;

    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;

    ctx.clearRect(0, 0, canvas.width, canvas.height);

    const lm = res.multiHandLandmarks?.[0];

    if (!lm) {
        history = [];
        reset();
        $('msgOut').textContent = 'ضع يدك';
        return;
    }

    drawConnectors(ctx, lm, HAND_CONNECTIONS, {
        color: '#22d3ee',
        lineWidth: 3
    });

    drawLandmarks(ctx, lm, {
        color: '#f59e0b',
        radius: 3
    });

    const f = fingers(lm);
    const move = movement(lm);

    const numbers = features(
        lm,
        res.multiHandedness[0].label === 'Left'
    );

    $('fingerOut').textContent =
        'المفرود: ' +
        (NAMES.filter((n,i) => f[i]).join('، ') || 'لا شيء');

    $('moveOut').textContent =
        'الحركة: ' +
        (move.wag ? 'السبابة تتحرك' :
        move.still ? 'اليد ثابتة' : 'اليد تتحرك');

    if (recording > 0) {
        samples.push({
            l: $('letterSel').value,
            n: numbers
        });

        $('msgOut').textContent = 'تسجيل... ' + (--recording);

        if (!recording) save();

        return;
    }

    if (Date.now() - lastPush < 1200) return;

    const letter = classify(f, numbers, move.wag);

    const ok = letter &&
        (letter === 'ر' ? move.wag : move.still);

    if (!ok) {
        if (autoAdd) reset();
        else {
            count = 0;
            last = '';
        }

        $('msgOut').textContent =
            letter === 'ر' ? 'حرّك السبابة' :
            letter ? 'ثبّت يدك' : 'غير مطابق (علّم الحرف)';

        return;
    }

    count = letter === last
        ? Math.min(NEED, count+1) : 1;

    last = letter;

    $('prog').style.width = count/NEED*100 + '%';
    $('msgOut').textContent = 'تحقق...';

    if (count === NEED) {
        current = letter;
        $('charOut').textContent = letter;
        $('msgOut').textContent = 'تم التعرف';

        cam.classList.add('hit');

        if (autoAdd) addLetter();
    }
}

// حفظ الحروف المتعلمة
function save() {
    try {
        localStorage.setItem('signSamples', JSON.stringify(samples));
    } catch(e) {
        alert('تعذر الحفظ');
    }

    $('trainOut').textContent =
        'الحروف المُعلَّمة: ' +
        ([...new Set(samples.map(s => s.l))].join(' ، ') || 'لا يوجد');
}

save();

// تشغيل MediaPipe
const hands = new Hands({
    locateFile: f =>
        `https://cdn.jsdelivr.net/npm/@mediapipe/hands@0.4.1675469240/${f}`
});

hands.setOptions({
    maxNumHands: 1,
    modelComplexity: 1,
    minDetectionConfidence: 0.7,
    minTrackingConfidence: 0.7
});

hands.onResults(onResults);

// تشغيل الكاميرا باستمرار
async function loop() {
    if (!running || busy) return;

    busy = true;

    if (video.readyState >= 2) {
        await hands.send({image: video});
    }

    busy = false;

    requestAnimationFrame(loop);
}

// فتح الكاميرا
async function openCam() {
    closeCam();

    const front = $('facing').value === 'user';

    video.classList.toggle('mirror', front);
    canvas.classList.toggle('mirror', front);

    try {
        stream = await navigator.mediaDevices.getUserMedia({
            video: {
                facingMode: {ideal: $('facing').value},
                width: 640,
                height: 480
            }
        });

        video.srcObject = stream;

        await video.play();

        running = true;

        $('camBtn').textContent = 'إغلاق الكاميرا';
        $('camBtn').className = 'danger';

        loop();

    } catch(e) {
        alert('تعذر فتح الكاميرا');
    }
}

// إغلاق الكاميرا
function closeCam() {
    running = false;
    recording = 0;
    history = [];

    stream?.getTracks().forEach(t => t.stop());

    stream = null;
    video.srcObject = null;

    ctx.clearRect(0, 0, canvas.width, canvas.height);

    reset();

    $('camBtn').textContent = 'فتح الكاميرا';
    $('camBtn').className = 'primary';
}

// الأزرار
$('camBtn').onclick = () =>
    running ? closeCam() : openCam();

$('facing').onchange = () => {
    if (running) openCam();
};

$('autoBtn').onclick = () => {
    autoAdd = !autoAdd;

    $('autoBtn').textContent =
        'تلقائي: ' + (autoAdd ? 'نعم' : 'لا');
};

$('addBtn').onclick = addLetter;

$('spaceBtn').onclick = () => {
    word += ' ';
    $('word').textContent = word;
};

$('backBtn').onclick = () => {
    word = word.slice(0, word.endsWith('لا') ? -2 : -1);
    $('word').textContent = word;
};

$('clearBtn').onclick = () => {
    word = '';
    $('word').textContent = '';
};

// تدريب الحروف
$('trainBtn').onclick = () => {
    if (!running) return alert('افتح الكاميرا أولاً');

    $('trainOut').textContent = 'جهّز يدك، يبدأ التسجيل بعد 3 ثوانٍ';

    setTimeout(() => recording = 30, 3000);
};

$('forgetBtn').onclick = () => {
    samples = samples.filter(
        s => s.l !== $('letterSel').value
    );

    save();
};

// رفع صورة
$('fileInput').onchange = e => {
    if (e.target.files[0]) {
        $('chartImg').src = URL.createObjectURL(e.target.files[0]);
    }
};

// الوضع الفاتح والداكن
$('themeBtn').onclick = () => {
    document.body.classList.toggle('light');

    $('themeBtn').textContent =
        document.body.classList.contains('light')
        ? 'الوضع: فاتح' : 'الوضع: داكن';
};
