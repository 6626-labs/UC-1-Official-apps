## Name the lines: legend ("one", "two") or legend ({"one", "two"}).
function legend (varargin)
  if (nargin == 1 && iscell (varargin{1}))
    varargin = varargin{1};
  endif
  names = {};
  for i = 1:numel (varargin)
    if (ischar (varargin{i}) && ! any (strcmpi (varargin{i}, {"location", "off", "hide", "show", "northeast", "northwest", "southeast", "southwest", "best", "north", "south", "east", "west", "northoutside", "southoutside", "eastoutside", "westoutside", "orientation", "horizontal", "vertical", "boxon", "boxoff"})))
      names{end+1} = varargin{i};
    endif
  endfor
  __mdfig__ ("set", "legend", names);
  __mdfig__ ("emit");
endfunction
