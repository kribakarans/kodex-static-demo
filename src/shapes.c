#include "shapes.h"
#include <math.h>

double circle_area(const Circle *c) {
    return M_PI * c->radius * c->radius;
}

double circle_perimeter(const Circle *c) {
    return 2 * M_PI * c->radius;
}

double rectangle_area(const Rectangle *r) {
    return r->width * r->height;
}

double rectangle_perimeter(const Rectangle *r) {
    return 2 * (r->width + r->height);
}
