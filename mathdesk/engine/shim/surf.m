## -*- texinfo -*-
## @deftypefn {} {} surf (@var{Z})
## @deftypefnx {} {} surf (@var{X}, @var{Y}, @var{Z})
## Draw a surface. @var{X} and @var{Y} may be vectors or matrices like @var{Z}.
## @end deftypefn
function surf (varargin)
  __mdsurface__ ("surf", varargin{:});
endfunction
