#ifndef SHAPES_H
#define SHAPES_H

typedef struct {
    double radius;
} Circle;

typedef struct {
    double width;
    double height;
} Rectangle;

double circle_area(const Circle *c);
double circle_perimeter(const Circle *c);
double rectangle_area(const Rectangle *r);
double rectangle_perimeter(const Rectangle *r);

#endif
