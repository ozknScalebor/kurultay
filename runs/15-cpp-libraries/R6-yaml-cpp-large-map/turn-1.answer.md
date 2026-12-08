Sorun: `node_data::insert_map_pair` (src/node_data.cpp) her eklemede tüm saklanmış anahtarlar üzerinde lineer tarama yapıyordu → n anahtarlı map için O(n²). Ölçüm (özgün kod): 50k anahtar = 6.86s, 10k anahtar = 0.28s; 200k dakikalar sürüyordu.

Çözüm: node_data'ya, ilk kullanımda ayrılan (`mutable std::unique_ptr<KeyIndex>`) bir yinelenen-anahtar indeksi eklendi:
- İlk 16 anahtara kadar eski lineer tarama kullanılır; 16'dan sonra anahtarlar scalar'ın hash'ine göre 1009 kovaya dağıtılır, çakışmal