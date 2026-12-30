// The little mandrake: a pale root with leaves on its head. The colour of the leaves is the status (docs/BRANDING.md).
#pragma once
#include "canvas.h"
namespace buddy {
enum class Mood { Sleep, Idle, Work, Cheer, Wave };
/** x/y = middle of the body, scale 1 = about 130 px high, t = seconds. */
void drawMascot(Canvas& c, float x, float y, float scale, Mood mood, float t, Color background);
}  // namespace buddy
