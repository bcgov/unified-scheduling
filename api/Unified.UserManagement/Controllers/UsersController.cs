using FluentValidation;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Unified.Authorization;
using Unified.Authorization.Claims;
using Unified.Common.Filters;
using Unified.Common.ImageFormat;
using Unified.UserManagement.Models;
using Unified.UserManagement.Options;
using Unified.UserManagement.Services;
using Unified.UserManagement.Validators;

namespace Unified.UserManagement.Controllers;

[ApiController]
[Route("api/[controller]")]
[Authorize]
public class UsersController(
    IUserService userService,
    UserRequestValidator userRequestValidator,
    AssignUserRoleRequestValidator assignUserRoleRequestValidator,
    ExpireUserRoleRequestValidator expireUserRoleRequestValidator,
    IAuthorizationService authorizationService
) : ControllerBase
{
    /// <summary>
    /// Returns users filtered by optional query parameters.
    /// </summary>
    /// <param name="queryParams">Optional filters for user search and status.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>A list of users.</returns>
    [HttpGet]
    [Authorize(Policy = UserManagementPolicies.UsersView)]
    [ProducesResponseType(typeof(IEnumerable<UserResponse>), StatusCodes.Status200OK)]
    public async Task<ActionResult<IEnumerable<UserResponse>>> Get(
        [FromQuery] UserQueryParams? queryParams,
        CancellationToken cancellationToken
    )
    {
        var users = await userService.GetAllAsync(queryParams, cancellationToken);
        return Ok(users);
    }

    /// <summary>
    /// Returns a page of users filtered by optional query parameters.
    /// </summary>
    /// <param name="queryParams">Optional filters and paging (Page, PageSize).</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>A page of users with the total match count.</returns>
    [HttpGet("paged")]
    [Authorize(Policy = UserManagementPolicies.UsersView)]
    [ProducesResponseType(typeof(PagedUserResponse), StatusCodes.Status200OK)]
    public async Task<ActionResult<PagedUserResponse>> GetPaged(
        [FromQuery] PagedUserQueryParams? queryParams,
        CancellationToken cancellationToken
    )
    {
        if (!User.HasClaim(UnifiedClaimTypes.Permission, nameof(Permissions.UserGlobalSearch)))
        {
            if (
                !int.TryParse(User.FindFirst(UnifiedClaimTypes.HomeLocationId)?.Value, out var homeLocationId)
                || homeLocationId <= 0
                || (queryParams?.LocationId is { Count: > 0 } locations && locations.Any(id => id != homeLocationId))
            )
            {
                return Forbid();
            }

            queryParams = (queryParams ?? new PagedUserQueryParams()) with { LocationId = [homeLocationId] };
        }

        return Ok(await userService.GetPagedAsync(queryParams, cancellationToken));
    }

    /// <summary>
    /// Returns a user by id.
    /// </summary>
    /// <param name="id">The user identifier.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The requested user if found.</returns>
    [HttpGet("{id:guid}")]
    [ProducesResponseType(typeof(UserResponse), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<ActionResult<UserResponse>> GetById(Guid id, CancellationToken cancellationToken)
    {
        if (id != User.TryGetCurrentUserId())
        {
            var result = await authorizationService.AuthorizeAsync(User, UserManagementPolicies.UsersViewOtherProfiles);
            if (!result.Succeeded)
            {
                return Forbid();
            }
        }

        var user = await userService.GetByIdAsync(id, cancellationToken);
        if (user is null)
        {
            return NotFound();
        }

        return Ok(user);
    }

    /// <summary>
    /// Returns a user's first and last name for audit display.
    /// </summary>
    /// <param name="id">The user identifier.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The requested user's name if found.</returns>
    [HttpGet("{id:guid}/name")]
    [ProducesResponseType(typeof(UserNameResponse), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<ActionResult<UserNameResponse>> GetNameById(Guid id, CancellationToken cancellationToken)
    {
        var userName = await userService.GetNameByIdAsync(id, cancellationToken);
        if (userName is null)
        {
            return NotFound();
        }

        return Ok(userName);
    }

    /// <summary>
    /// Returns role assignments for a user.
    /// </summary>
    /// <param name="id">The user identifier.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The list of assigned roles for the user.</returns>
    [HttpGet("{id:guid}/roles")]
    [Authorize(Policy = UserManagementPolicies.UserRoleAssign)]
    [ProducesResponseType(typeof(IEnumerable<UserRoleResponseDto>), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<ActionResult<IEnumerable<UserRoleResponseDto>>> GetRoles(
        Guid id,
        CancellationToken cancellationToken
    )
    {
        var userRoles = await userService.GetRolesAsync(id, cancellationToken);
        return Ok(userRoles);
    }

    /// <summary>
    /// Creates a new user.
    /// </summary>
    /// <param name="request">The user payload.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The newly created user.</returns>
    [HttpPost]
    [Authorize(Policy = UserManagementPolicies.UsersCreate)]
    [ProducesResponseType(typeof(UserResponse), StatusCodes.Status201Created)]
    [ProducesResponseType(typeof(ProblemDetails), StatusCodes.Status400BadRequest)]
    public async Task<ActionResult<UserResponse>> Create(
        [FromBody] UserRequestDto request,
        CancellationToken cancellationToken
    )
    {
        await userRequestValidator.ValidateAndThrowAsync(request, cancellationToken);

        var user = await userService.CreateAsync(request, cancellationToken);

        return Created($"/api/users/{user.Id}", user);
    }

    /// <summary>
    /// Updates an existing user.
    /// </summary>
    /// <param name="id">The user identifier.</param>
    /// <param name="request">The updated user payload.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The updated user if found.</returns>
    [HttpPut("{id:guid}")]
    [Authorize(Policy = UserManagementPolicies.UsersEdit)]
    [ProducesResponseType(typeof(UserResponse), StatusCodes.Status200OK)]
    [ProducesResponseType(typeof(ProblemDetails), StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<ActionResult<UserResponse>> Update(
        Guid id,
        [FromBody] UserRequestDto request,
        CancellationToken cancellationToken
    )
    {
        await userRequestValidator.ValidateAndThrowAsync(request, cancellationToken);

        var user = await userService.UpdateAsync(id, request, cancellationToken);
        if (user is null)
        {
            return NotFound();
        }

        return Ok(user);
    }

    /// <summary>
    /// Assigns a role to a user.
    /// </summary>
    /// <param name="id">The user identifier.</param>
    /// <param name="request">The role assignment payload.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The assigned user role if the user exists.</returns>
    [HttpPost("{id:guid}/roles")]
    [Authorize(Policy = UserManagementPolicies.UserRoleAssign)]
    [ProducesResponseType(typeof(UserRoleResponseDto), StatusCodes.Status200OK)]
    [ProducesResponseType(typeof(ProblemDetails), StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<ActionResult<UserRoleResponseDto>> AssignRole(
        Guid id,
        [FromBody] AssignUserRoleRequestDto request,
        CancellationToken cancellationToken
    )
    {
        await assignUserRoleRequestValidator.ValidateAndThrowAsync(request, cancellationToken);

        var userRole = await userService.AssignRoleAsync(id, request, cancellationToken);
        return Ok(userRole);
    }

    /// <summary>
    /// Expires a role assignment for a user.
    /// </summary>
    /// <param name="id">The user identifier.</param>
    /// <param name="request">The role expiry payload.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The updated user role assignment.</returns>
    [HttpPost("{id:guid}/roles/expire")]
    [Authorize(Policy = UserManagementPolicies.UserRoleAssign)]
    [ProducesResponseType(typeof(UserRoleResponseDto), StatusCodes.Status200OK)]
    [ProducesResponseType(typeof(ProblemDetails), StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<ActionResult<UserRoleResponseDto>> ExpireRole(
        Guid id,
        [FromBody] ExpireUserRoleRequestDto request,
        CancellationToken cancellationToken
    )
    {
        await expireUserRoleRequestValidator.ValidateAndThrowAsync(request, cancellationToken);

        var userRole = await userService.ExpireRoleAsync(id, request, cancellationToken);
        return Ok(userRole);
    }

    /// <summary>
    /// Returns the profile photo for a user.
    /// </summary>
    /// <param name="id">The user identifier.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The photo file if found.</returns>
    [HttpGet("{id:guid}/photo")]
    [Authorize(Policy = UserManagementPolicies.UsersView)]
    [Produces("image/jpeg", "image/png")]
    [ProducesResponseType(StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<IActionResult> GetPhoto(Guid id, CancellationToken cancellationToken)
    {
        var photo = await userService.GetPhotoAsync(id, cancellationToken);
        if (photo is null || photo.Length == 0)
        {
            return NotFound();
        }

        var contentType = ImageFormatDetector.Detect(photo) ?? ImageFormatDetector.JpegContentType;
        return File(photo, contentType);
    }

    /// <summary>
    /// Uploads or replaces the profile photo for a user.
    /// </summary>
    /// <param name="id">The user identifier.</param>
    /// <param name="photo">The photo file (JPEG or PNG).</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The updated user if found.</returns>
    [HttpPost("{id:guid}/upload-photo")]
    [Authorize(Policy = UserManagementPolicies.UsersEdit)]
    [RequestFormLimitsFromOptions<UserManagementOptions>(
        nameof(UserManagementOptions.UploadPhotoSizeLimitKb),
        multiplier: 1024
    )]
    [ProducesResponseType(typeof(UserResponse), StatusCodes.Status200OK)]
    [ProducesResponseType(StatusCodes.Status400BadRequest)]
    [ProducesResponseType(StatusCodes.Status404NotFound)]
    public async Task<ActionResult<UserResponse>> UploadPhoto(
        Guid id,
        IFormFile photo,
        CancellationToken cancellationToken
    )
    {
        if (photo is null || photo.Length == 0)
        {
            throw new InvalidOperationException("No photo provided.");
        }

        using var ms = new MemoryStream();
        await photo.CopyToAsync(ms, cancellationToken);
        var bytes = ms.ToArray();

        if (ImageFormatDetector.Detect(bytes) is null)
        {
            throw new InvalidOperationException("Only JPEG and PNG images are supported.");
        }

        var user = await userService.UploadPhotoAsync(id, bytes, cancellationToken);
        if (user is null)
        {
            return NotFound();
        }

        return Ok(user);
    }
}
