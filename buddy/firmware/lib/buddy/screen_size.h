// Size of the display in pixels, from the build target. Everything is laid out 240 units wide; the rest of the height is used.
#pragma once
#ifndef BUDDY_WIDTH
#define BUDDY_WIDTH 320
#define BUDDY_HEIGHT 480
#endif
#if BUDDY_WIDTH != 240 && BUDDY_WIDTH != 320
#error "No fonts for this width: add them in buddy/tools/make_fonts.py"
#endif
