cJSONUtils_MergePatch'in hedefin kendi alt düğümünü patch olarak aldığında ürettiği heap-use-after-free düzeltildi.

Kök neden: `merge_patch` (cJSON_Utils.c) hedefi değiştirirken hedefin parçalarını serbest bırakıyor. Patch hedefin bir alt düğümü olduğunda (ör. target = {"a":[1,2,3]}, patch = target["a"]) dallardaki `cJSON_Delete(target)` yamanın kendisini de serbest bırakıyor, ardından `cJSON_Duplicate(patch, 1)` serbest belleği okuyor (ASan: free @ cJSON_Utils.c:1328, UAF read @ 1329).

Düzelt