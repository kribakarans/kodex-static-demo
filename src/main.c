#include <stdio.h>
#include "shapes.h"

static void print_report(const char *label, double area, double perimeter) {
    printf("%s: area=%.2f perimeter=%.2f\n", label, area, perimeter);
}

int main(void) {
    Circle c = { .radius = 3.0 };
    Rectangle r = { .width = 4.0, .height = 5.0 };

    print_report("Circle", circle_area(&c), circle_perimeter(&c));
    print_report("Rectangle", rectangle_area(&r), rectangle_perimeter(&r));

    return 0;
}
