## -*- texinfo -*-
## @deftypefn {} {} contour (@var{Z})
## @deftypefnx {} {} contour (@var{X}, @var{Y}, @var{Z})
## @deftypefnx {} {} contour (@var{X}, @var{Y}, @var{Z}, @var{levels})
## Draw level curves. @var{levels} is a count or a vector of values.
## @end deftypefn
function contour (varargin)
  if (nargin < 1)
    print_usage ();
  endif
  lv = 10;
  if (nargin == 1)
    Z = varargin{1};
    [X, Y] = meshgrid (1:columns (Z), 1:rows (Z));
  elseif (nargin == 2)
    Z = varargin{1}; lv = varargin{2};
    [X, Y] = meshgrid (1:columns (Z), 1:rows (Z));
  else
    X = varargin{1}; Y = varargin{2}; Z = varargin{3};
    if (nargin > 3) lv = varargin{4}; endif
    if (isvector (X) && isvector (Y))
      [X, Y] = meshgrid (X, Y);
    endif
  endif
  if (numel (lv) == 1)
    lv = linspace (min (Z(:)), max (Z(:)), lv + 2)(2:end-1);
  endif
  if (numel (Z) > 40000)
    error ("contour: the grid has %d points; use at most 40000", numel (Z));
  endif
  __mdfig__ ("prepare");
  __mdfig__ ("add", struct ("type", "contour", "x", X, "y", Y, "z", Z, "levels", lv(:).', "name", ""));
  __mdfig__ ("emit");
endfunction
