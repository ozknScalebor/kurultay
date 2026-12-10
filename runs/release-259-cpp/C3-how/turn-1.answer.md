TextBox sınıfında metin çizimi `src/textbox.cpp` dosyasındaki `TextBox::draw` metodunda NanoVG kütüphanesi (`NVGcontext *ctx`) kullanılarak yapılır.

Sağlanan proje bağlamında görülen çizim ve hesaplama adımları şunlardır:

**1. İmleç (caret) çizimi**
Metin imleci dikey turuncu bir çizgi olarak çizilir. Bu çizimde:
- `nvgLineTo` ile çizginin koordinatları belirlenir (çizgi, `drawPos.y() - lineh * 0.5f` ile `drawPos.y() + lineh * 0.5f` arasında dikey olarak çizilir).
- `nvgStrokeColor(ctx, nvgRGBA(255, 192, 0, 255))` ile çizgi rengi turuncu (RGB: 255, 192, 0) olarak ayarlanır.
- `nvgStrokeWidth(ctx, 1.0f)` ile çizgi kalınlığı 1.0f yapılır.
- `nvgStroke(ctx)` ile çizim tamamlanır.
- Çizim bloğu `nvgRestore(ctx)` çağrısı ile kapatılır (bu, muhtemelen bir `nvgSave` sonrası kırpma veya dönüşüm geri yüklemesi içindir).

**2. Karakter pozisyonlarının hesaplanması (glyph konumları)**
Metin içindeki imleç ve seçim pozisyonları `NVGglyphPosition` dizisi (`glyphs`) üzerinden hesaplanır:
- `cursorIndex2Position(int index, float lastx, const NVGglyphPosition *glyphs, int size)`: Verilen karakter indeksinin x koordinatını döndürür; eğer `index == size` ise son pozisyon olan `lastx` değerini verir.
- `position2CursorIndex(float posx, float lastx, const NVGglyphPosition *glyphs, int size)`: Verilen x koordinatına en yakın karakter indeksini hesaplar.
- `updateCursor(NVGcontext *, float lastx, const NVGglyphPosition *glyphs, int size)`: Fare basma (`mMouseDownPos`) veya sürükleme (`mMouseDragPos`) olaylarına göre `mCursorPos` ve `mSelectionPos` değerlerini günceller.

**3. Metin içeriği ve seçim yönetimi**
- Metin içeriği `mValueTemp` dizesinde tutulur.
- `mouseButtonEvent` fonksiyonunda çift tıklama (0.25 saniyeden kısa aralıkla yapılan tıklama) tüm metni seçer: `mSelectionPos = 0` ve `mCursorPos = (int) mValueTemp.size()` olarak ayarlanır.

**Belirsizlik notu:** Metnin kendisinin (karakterlerin) ekrana çizimini yapan NanoVG metin fonksiyonunun (örneğin `nvgText`) çağrısı, sağlanan kod parçasının kesilmiş bölümünde yer almadığından burada açıkça görünmemektedir; ancak çizim bağlamında `NVGglyphPosition` dizisinin kullanıldığı ve imleç hesaplamalarında bu dizinin referans alındığı kesindir.