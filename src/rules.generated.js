// Сгенерировано scripts/generate-rules.mjs из src/rules/*.json — не редактируйте вручную.
// Источник истины по правилам и технологическим значениям — файлы src/rules/*.json.

export const PRODUCT_TEMPLATES = {
  "cabinet-base": {
    "id": "cabinet-base",
    "name": "Тумбочка",
    "status": "ready",
    "order": 1,
    "rules": {
      "floorGap": 16,
      "floorGapRule": "R-001",
      "edgeThickness": 2,
      "plinthRecess": 50,
      "doorGap": 2,
      "doorGapBetween": 2,
      "doorStandoff": 2,
      "doorInsetGap": 2,
      "minDoorWidth": 100,
      "removableShelfGap": 2,
      "shelfTopClearance": 150,
      "shelfBottomClearance": 100,
      "maxShelves": 3,
      "shelfDepthFractions": {
        "full": 1,
        "half": 0.5,
        "third": 0.3333333333
      }
    }
  },
  "reception": {
    "id": "reception",
    "name": "Стойка ресепшен",
    "status": "stub",
    "order": 2
  },
  "doors": {
    "id": "doors",
    "name": "Двери",
    "status": "stub",
    "order": 3
  },
  "wardrobe": {
    "id": "wardrobe",
    "name": "Шкаф",
    "status": "stub",
    "order": 4
  }
};

export const TEMPLATE_ORDER = ["cabinet-base","reception","doors","wardrobe"];
